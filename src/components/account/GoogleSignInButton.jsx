import React, { useEffect, useRef, useState } from 'react';
import api from '../../api/axios';
import { ERROR_IN } from './formFeedback';

// Sign in with Google through Google Identity Services. The button only appears when the API reports
// it is set up (GOOGLE_CLIENT_ID on the server), so a fresh clone shows the normal form alone.
// vercel.json's Content-Security-Policy allows Google's script, styles and frames for this.
const GSI_SRC = 'https://accounts.google.com/gsi/client';
const MAX_BUTTON_WIDTH = 400; // Google's own limit
const FALLBACK_WIDTH = 320;

let gsiPromise = null;
/** Loads Google's script once per page. Resolves to window.google. */
const loadGoogleScript = () => {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (!gsiPromise) {
    gsiPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GSI_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => (window.google?.accounts?.id ? resolve(window.google) : reject(new Error('Google sign-in did not load')));
      script.onerror = () => {
        gsiPromise = null; // a later visit to the page may try again
        reject(new Error('Google sign-in did not load'));
      };
      document.head.appendChild(script);
    });
  }
  return gsiPromise;
};

/**
 * @param {{ onSignedIn: (data: { token: string, user: object, created: boolean }) => void, mode?: 'signin' | 'signup' }} props
 */
export default function GoogleSignInButton({ onSignedIn, mode = 'signin' }) {
  const holderRef = useRef(null);
  const onSignedInRef = useRef(onSignedIn);
  const [status, setStatus] = useState('loading'); // loading | ready | off
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    onSignedInRef.current = onSignedIn;
  }, [onSignedIn]);

  useEffect(() => {
    let cancelled = false;

    const handleCredential = async ({ credential }) => {
      setBusy(true);
      setError('');
      try {
        const { data } = await api.post('/auth/google', { credential });
        onSignedInRef.current(data);
      } catch (err) {
        if (!cancelled) setError(err.response?.data?.message || 'Google sign-in failed. Please try again.');
      } finally {
        if (!cancelled) setBusy(false);
      }
    };

    const setUp = async () => {
      try {
        const { data } = await api.get('/auth/google/config');
        if (!data?.enabled || !data.clientId) {
          if (!cancelled) setStatus('off');
          return;
        }
        const google = await loadGoogleScript();
        const holder = holderRef.current;
        if (cancelled || !holder) return;
        const dark = document.documentElement.classList.contains('dark');
        google.accounts.id.initialize({
          client_id: data.clientId,
          callback: handleCredential,
          ux_mode: 'popup',
          context: mode === 'signup' ? 'signup' : 'signin',
        });
        google.accounts.id.renderButton(holder, {
          type: 'standard',
          theme: dark ? 'filled_black' : 'outline',
          size: 'large',
          shape: 'pill',
          text: mode === 'signup' ? 'signup_with' : 'continue_with',
          logo_alignment: 'center',
          width: Math.min(MAX_BUTTON_WIDTH, holder.offsetWidth || FALLBACK_WIDTH),
        });
        setStatus('ready');
      } catch {
        // Not set up, blocked (ad blocker, network) or the API is asleep: the password form still works
        if (!cancelled) setStatus('off');
      }
    };

    setUp();
    return () => {
      cancelled = true;
    };
  }, [mode]);

  if (status === 'off') return null;
  const ready = status === 'ready';

  return (
    <div className={ready ? 'mb-6 space-y-4' : 'invisible h-0 overflow-hidden'} aria-hidden={ready ? undefined : true}>
      <div
        ref={holderRef}
        aria-busy={busy || undefined}
        className={`flex min-h-[44px] justify-center transition-opacity duration-150 ${busy ? 'pointer-events-none opacity-60' : ''}`}
      />
      {error && <p key={error} role="alert" className={`rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger ${ERROR_IN}`}>{error}</p>}
      <div className="flex items-center gap-3 text-xs font-semibold uppercase tracking-wider text-muted" aria-hidden="true">
        <span className="h-px flex-1 bg-line" />
        or with your email
        <span className="h-px flex-1 bg-line" />
      </div>
    </div>
  );
}
