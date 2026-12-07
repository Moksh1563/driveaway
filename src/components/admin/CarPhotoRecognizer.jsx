import React, { useState } from 'react';
import { Camera, Loader2, Sparkles } from 'lucide-react';
import api from '../../api/axios';

// "Fill from a photo" in the admin car editor: the admin picks a photo, the API recognises the car
// (POST /api/cars/recognize) and the editor fills its form from the answer. The photo is shrunk in the
// browser first: the model needs no more than ~1568 px, and a small upload is faster.
const MAX_EDGE_PX = 1568;
const JPEG_QUALITY = 0.9;
const MAX_SOURCE_MB = 25;
const RECOGNIZE_TIMEOUT_MS = 120000;
const ACCEPT = 'image/jpeg,image/png,image/webp,image/avif,image/gif';
const CONFIDENCE_TEXT = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence: a best guess' };

/** Decodes an image file and re-encodes it as a JPEG no larger than MAX_EDGE_PX on its long side. */
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('This photo could not be opened. Try a JPG or PNG.'));
      el.src = url;
    });
    const scale = Math.min(1, MAX_EDGE_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs get a white background instead of black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (!blob) throw new Error('This photo could not be prepared. Try a JPG or PNG.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * @param {{
 *   onPhotoChosen?: (file: File) => void,
 *   onRecognized: (result: { car: object, confidence: string, notes: string }) => void,
 *   disabled?: boolean,
 *   preparePhoto?: (file: File) => Promise<Blob>,
 * }} props preparePhoto is swapped in by tests (jsdom cannot decode images)
 */
export default function CarPhotoRecognizer({ onPhotoChosen, onRecognized, disabled = false, preparePhoto = shrinkPhoto }) {
  const [status, setStatus] = useState('idle'); // idle | working | done | error
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);
  const working = status === 'working';

  const fail = (text) => {
    setStatus('error');
    setMessage(text);
  };

  const handleFile = async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return fail('Choose a photo (JPG, PNG, WEBP, AVIF or GIF).');
    if (file.size > MAX_SOURCE_MB * 1024 * 1024) return fail(`Choose a photo under ${MAX_SOURCE_MB} MB.`);

    setStatus('working');
    setMessage('');
    setResult(null);
    onPhotoChosen?.(file);
    try {
      const photo = await preparePhoto(file);
      const formData = new FormData();
      formData.append('image', photo, 'car.jpg');
      const { data } = await api.post('/cars/recognize', formData, { timeout: RECOGNIZE_TIMEOUT_MS });
      setResult(data);
      setStatus('done');
      onRecognized(data);
    } catch (err) {
      fail(err.response?.data?.message || err.message || 'Could not recognise this car. Fill in the details by hand.');
    }
  };

  const buttonText = working ? 'Recognising…' : status === 'done' ? 'Try another photo' : 'Choose car photo';

  return (
    <section className="mb-5 rounded-chip border border-line bg-raised p-4" aria-labelledby="car-photo-fill-title">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h3 id="car-photo-fill-title" className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-ink">
            <Sparkles className="h-4 w-4" aria-hidden="true" /> Fill from a photo
          </h3>
          <p className="mt-0.5 text-[11px] text-muted">
            Add a photo of the car: it is recognised and the details below are filled in for you to check.
          </p>
        </div>
        <label
          className={`relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-ink px-3.5 py-2.5 text-xs font-bold text-ground transition-[background-color,transform] duration-150 ease-out hover:bg-ink/85 active:scale-[0.97] focus-within:ring-2 focus-within:ring-ink focus-within:ring-offset-2 focus-within:ring-offset-surface ${working || disabled ? 'pointer-events-none opacity-60' : ''}`}
        >
          {working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Camera className="h-4 w-4" aria-hidden="true" />}
          {buttonText}
          <input
            type="file"
            accept={ACCEPT}
            onChange={handleFile}
            disabled={working || disabled}
            aria-label="Choose a car photo to recognise"
            className="sr-only"
          />
        </label>
      </div>

      <div aria-live="polite">
        {working && <p className="mt-3 text-xs text-muted">Looking at the car. This can take up to a minute.</p>}
        {status === 'done' && result && (
          <div className="mt-3 rounded-xl bg-ink/[0.06] px-3.5 py-3 text-xs">
            <p className="font-bold text-ink">
              Recognised: {result.car.name}
              {result.car.yearModel ? ` (${result.car.yearModel})` : ''}
              <span className="ml-2 font-semibold text-muted">· {CONFIDENCE_TEXT[result.confidence] || CONFIDENCE_TEXT.low}</span>
            </p>
            {result.notes && <p className="mt-1 text-muted">{result.notes}</p>}
            <p className="mt-1 text-muted">The details and a suggested daily rate are filled in below. Check them before saving.</p>
          </div>
        )}
        {status === 'error' && <p role="alert" className="mt-3 rounded-xl bg-danger/10 px-3.5 py-3 text-xs font-semibold text-danger">{message}</p>}
      </div>
    </section>
  );
}
