import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import Button from '../components/ui/Button';
import AuthShell, { PasswordChecklist } from '../components/layout/AuthShell';
import GoogleSignInButton from '../components/account/GoogleSignInButton';
import PasswordEye from '../components/account/PasswordEye';
import { ERROR_IN, useShake } from '../components/account/formFeedback';
import { isEmail, isIndianMobile, passwordOk } from '../hooks/useFieldErrors';

// The server sends at most one code email a minute, so the resend button waits the same time
const RESEND_SECONDS = 60;

/** Seconds left until `until` (a Date.now() time), ticking once a second. */
function useSecondsLeft(until) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/**
 * Second step of sign-up: the 6-digit code emailed to the address. The account only exists once
 * the code is accepted; the server then answers like a sign-in ({ token, user }).
 */
function CodeStep({ email, signupToken, sentAt, onVerified, onRestart, onChangeEmail, onResent }) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resendAt, setResendAt] = useState(sentAt + RESEND_SECONDS * 1000);
  const secondsLeft = useSecondsLeft(resendAt);
  const [formRef, shake] = useShake();
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const fail = (message) => { setNotice(''); setError(message); shake(); };

  const handleVerify = async (e) => {
    e.preventDefault();
    setError('');
    const digits = code.replace(/\D/g, '');
    if (digits.length !== 6) return fail('Enter the 6-digit code from the email.');
    setLoading(true);
    try {
      const { data } = await api.post('/auth/register/verify', { email, code: digits, signupToken });
      onVerified(data);
    } catch (err) {
      const message = err.response?.data?.message || 'Could not check the code. Try again.';
      // The pending sign-up is gone (expired or too many wrong codes): start again from the form
      if (err.response?.data?.code === 'SIGNUP_RESTART') onRestart(message);
      else fail(message);
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setError('');
    setNotice('');
    setResending(true);
    try {
      const { data } = await api.post('/auth/register/resend', { email, signupToken });
      const now = Date.now();
      setResendAt(now + RESEND_SECONDS * 1000);
      onResent(now);
      setCode('');
      setNotice(data?.message || 'A new code is on its way.');
      inputRef.current?.focus();
    } catch (err) {
      fail(err.response?.data?.message || 'Could not send a new code. Try again.');
    } finally {
      setResending(false);
    }
  };

  return (
    <form ref={formRef} onSubmit={handleVerify} className="space-y-5" noValidate>
      <div>
        <h2 className="text-xl font-bold text-ink">Check your email</h2>
        <p className="mt-2 text-sm text-muted">
          We sent a 6-digit code to <strong className="break-all font-semibold text-ink">{email}</strong>. It works for 10 minutes.
        </p>
      </div>

      <label className="block">
        <span className="field-label">6-digit code</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          aria-describedby="signup-code-help"
          className="field text-center font-mono text-2xl tracking-[0.5em] tabular-nums"
        />
      </label>
      <p id="signup-code-help" className="!mt-1.5 text-xs text-muted">Not in your inbox? Check spam or promotions.</p>

      {error && <p key={error} role="alert" className={`rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger ${ERROR_IN}`}>{error}</p>}
      {notice && <p role="status" className="rounded-xl bg-ink/5 px-4 py-3 text-sm text-ink">{notice}</p>}

      <Button type="submit" loading={loading} className="w-full !py-4 text-base">
        Verify and create account <ArrowRight className="h-4 w-4" />
      </Button>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <Button type="button" variant="ghost" size="sm" onClick={handleResend} loading={resending} disabled={secondsLeft > 0 || resending}>
          {secondsLeft > 0 ? <span className="tabular-nums">Resend code in {secondsLeft}s</span> : 'Resend code'}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onChangeEmail}>
          Use a different email
        </Button>
      </div>
    </form>
  );
}

export default function RegisterPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = typeof location.state?.from === 'string' && location.state.from.startsWith('/') ? location.state.from : null;
  const [form, setForm] = useState({ name: '', username: '', email: '', phone: '', password: '', confirmPassword: '' });
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  // Set once the server has emailed a code: { email, signupToken, sentAt }. The form stays filled behind it.
  const [pending, setPending] = useState(null);
  // The last sign-up this page started. Sending the form again for the same email within the minute
  // shows the server it is still us, so it keeps the code already emailed instead of refusing.
  const lastSignup = useRef(null);
  const [formRef, shake] = useShake();

  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));
  const passOk = passwordOk(form.password);
  // A refused submit shows its reason and gives the form a small shake
  const fail = (message) => { setError(message); shake(); };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!isEmail(form.email)) return fail('Enter a valid email address, like you@example.com.');
    if (form.phone.trim() && !isIndianMobile(form.phone)) return fail('Enter a 10-digit Indian mobile number, or leave the phone empty.');
    if (!passOk) return fail('Your password needs 8 to 128 characters, with a letter and a number.');
    if (form.password !== form.confirmPassword) return fail('The two passwords do not match.');
    if (!agreed) return fail('Please accept the rental terms to continue.');
    setLoading(true);
    const email = form.email.trim();
    const previous = lastSignup.current?.email === email.toLowerCase() ? lastSignup.current : null;
    try {
      const { data } = await api.post('/auth/register', {
        name: form.name,
        username: form.username,
        email,
        phone: form.phone.trim(),
        password: form.password,
        ...(previous ? { signupToken: previous.signupToken } : {}),
      });
      // The account is created only once the emailed code is entered (CodeStep)
      const started = { email: data.email || email.toLowerCase(), signupToken: data.signupToken, sentAt: Date.now() };
      // Kept the earlier code: the resend countdown carries on from when that one was sent
      if (previous && previous.signupToken === data.signupToken) started.sentAt = previous.sentAt;
      lastSignup.current = started;
      setPending(started);
    } catch (err) {
      fail(err.response?.data?.message || 'Could not create your account. Try again.');
    } finally {
      setLoading(false);
    }
  };

  const field = (key, label, type, autoComplete, placeholder, required = true) => (
    <label className="block">
      <span className="field-label">{label}</span>
      <input type={type} required={required} value={form[key]} onChange={set(key)} autoComplete={autoComplete} placeholder={placeholder} className="field" />
    </label>
  );

  const handleVerified = (data) => {
    login(data.token, data.user);
    toast.success(`Welcome to Driveaway, ${data.user.name}`);
    navigate(redirectTo || '/dashboard', { replace: true });
  };

  // Back to the filled-in form, with the reason the code step ended
  const backToForm = (message = '') => {
    setPending(null);
    setError(message);
  };

  if (pending) {
    return (
      <AuthShell paint="Hypercar" title="Get the keys." lead="One last step: confirm your email with the code we sent.">
        <CodeStep
          email={pending.email}
          signupToken={pending.signupToken}
          sentAt={pending.sentAt}
          onVerified={handleVerified}
          onRestart={(message) => { lastSignup.current = null; backToForm(message); }}
          onResent={(at) => { lastSignup.current = { ...lastSignup.current, sentAt: at }; }}
          onChangeEmail={() => backToForm()}
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell paint="Hypercar" title="Get the keys." lead="Create an account once, then book any car in the fleet in about two minutes.">
      <GoogleSignInButton
        mode="signup"
        onSignedIn={(data) => {
          login(data.token, data.user);
          toast.success(`${data.created ? 'Welcome to Driveaway' : 'Welcome back'}, ${data.user.name}`);
          navigate(redirectTo || (data.user.role === 'admin' ? '/admin' : '/dashboard'), { replace: true });
        }}
      />
      <form ref={formRef} onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('name', 'Full name', 'text', 'name', 'Your name')}
          {field('username', 'Username', 'text', 'username', 'letters, numbers, _ or .')}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {field('email', 'Email', 'email', 'email', 'you@example.com')}
          {field('phone', 'Phone (optional)', 'tel', 'tel', '10-digit mobile', false)}
        </div>

        <label className="block">
          <span className="field-label">Password</span>
          <span className="relative block">
            <input type={showPw ? 'text' : 'password'} required autoComplete="new-password" value={form.password} onChange={set('password')} className="field !pr-12" />
            <button type="button" onClick={() => setShowPw((s) => !s)} aria-label={showPw ? 'Hide password' : 'Show password'} className="absolute right-1.5 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full text-muted transition-[color,transform] duration-150 ease-out hover:text-ink active:scale-[0.96]">
              <PasswordEye shown={showPw} />
            </button>
          </span>
        </label>
        <PasswordChecklist password={form.password} />

        {field('confirmPassword', 'Confirm password', showPw ? 'text' : 'password', 'new-password')}

        {/* Tapping a link inside the label opens it (in a new tab, so the form is kept) without toggling the box */}
        <label className="flex items-start gap-3 pt-1 text-sm text-muted">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-5 w-5 flex-shrink-0 rounded border-muted/75 bg-raised text-ink focus:ring-ink" />
          <span>
            I accept Driveaway&apos;s{' '}
            <Link to="/terms" target="_blank" rel="noopener noreferrer" className="font-semibold text-ink underline">rental terms</Link> and{' '}
            <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="font-semibold text-ink underline">privacy policy</Link>, and confirm I hold a valid driving licence.
          </span>
        </label>

        {error && <p key={error} role="alert" className={`rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger ${ERROR_IN}`}>{error}</p>}

        <Button type="submit" loading={loading} className="w-full !py-4 text-base">
          Create account <ArrowRight className="h-4 w-4" />
        </Button>
        <p className="text-center text-sm text-muted">
          Already have an account? <Link to="/login" state={location.state} className="font-semibold text-ink underline">Sign in</Link>
        </p>
      </form>
    </AuthShell>
  );
}
