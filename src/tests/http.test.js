import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import api, { serializeParams } from '../api/http';

// A fetch double: answers with the given response, or waits (honouring the abort signal) when hang is set
const jsonResponse = (status, body, headers = { 'Content-Type': 'application/json' }) => (
  new Response(body === undefined ? '' : JSON.stringify(body), { status, headers })
);

const hangingFetch = () => vi.fn((url, init) => new Promise((resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
}));

let fetchMock;
beforeEach(() => {
  localStorage.clear();
  fetchMock = vi.fn(async () => jsonResponse(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('http client: requests', () => {
  it('builds the URL from the base and query params, skipping undefined and null', async () => {
    const res = await api.get('/cars', { params: { limit: 9, search: 'bmw x5', type: undefined, fuel: null, ids: ['a', 'b'] } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/cars?limit=9&search=bmw%20x5&ids%5B%5D=a&ids%5B%5D=b');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(res).toMatchObject({ data: { ok: true }, status: 200 });
    expect(res.headers['content-type']).toBe('application/json');
  });

  it('returns no query string for empty params', () => {
    expect(serializeParams(undefined)).toBe('');
    expect(serializeParams({ a: undefined })).toBe('');
  });

  it('sends plain objects as JSON with a JSON content type', async () => {
    await api.post('/bookings', { car: 'c1', total: 10 });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.body).toBe(JSON.stringify({ car: 'c1', total: 10 }));
  });

  it('passes FormData through and drops a hand-set multipart content type', async () => {
    const form = new FormData();
    form.append('image', new Blob(['x']), 'a.png');
    await api.post('/upload', form, { headers: { 'Content-Type': 'multipart/form-data' } });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.body).toBe(form);
    expect(Object.keys(init.headers).some((k) => k.toLowerCase() === 'content-type')).toBe(false);
  });

  it('attaches the stored token and per-request headers', async () => {
    localStorage.setItem('driveaway_token', 'tok1');
    await api.patch('/x', { a: 1 }, { headers: { 'X-Test': 'yes' } });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer tok1');
    expect(init.headers['X-Test']).toBe('yes');
  });

  it('tolerates empty and non-JSON bodies', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await api.delete('/x')).data).toBe('');
    fetchMock.mockResolvedValueOnce(new Response('plain text', { status: 200 }));
    expect((await api.get('/x')).data).toBe('plain text');
  });

  it('returns a Blob for responseType blob', async () => {
    fetchMock.mockResolvedValueOnce(new Response('%PDF', { status: 200, headers: { 'Content-Type': 'application/pdf' } }));
    const { data } = await api.get('/bookings/1/invoice', { responseType: 'blob' });
    expect(data).toBeInstanceOf(Blob);
    expect(data.size).toBe(4);
  });
});

describe('http client: errors', () => {
  it('rejects non-2xx answers with response and config', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(400, { message: 'Bad dates', code: 'X' }));
    const err = await api.post('/bookings', { a: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('ERR_BAD_REQUEST');
    expect(err.response).toMatchObject({ status: 400, data: { message: 'Bad dates', code: 'X' } });
    expect(err.config).toMatchObject({ url: '/bookings', method: 'post' });
  });

  it('on 401 for the current token, clears the session and announces it', async () => {
    localStorage.setItem('driveaway_token', 'tok1');
    localStorage.setItem('driveaway_user', '{}');
    const expired = vi.fn();
    window.addEventListener('driveaway:auth-expired', expired);
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { message: 'Expired' }));
    const err = await api.get('/auth/me').catch((e) => e);
    window.removeEventListener('driveaway:auth-expired', expired);
    expect(err.response.status).toBe(401);
    expect(localStorage.getItem('driveaway_token')).toBeNull();
    expect(localStorage.getItem('driveaway_user')).toBeNull();
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('ignores a late 401 for a token that has since been replaced', async () => {
    localStorage.setItem('driveaway_token', 'old');
    const expired = vi.fn();
    window.addEventListener('driveaway:auth-expired', expired);
    fetchMock.mockImplementationOnce(async () => {
      localStorage.setItem('driveaway_token', 'new'); // a new sign-in while the request was out
      return jsonResponse(401, { message: 'Expired' });
    });
    await api.get('/auth/me').catch(() => {});
    window.removeEventListener('driveaway:auth-expired', expired);
    expect(localStorage.getItem('driveaway_token')).toBe('new');
    expect(expired).not.toHaveBeenCalled();
  });

  it('does not sign out on 401 for a request sent without a token', async () => {
    const expired = vi.fn();
    window.addEventListener('driveaway:auth-expired', expired);
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { message: 'Wrong password' }));
    const err = await api.post('/auth/login', {}).catch((e) => e);
    window.removeEventListener('driveaway:auth-expired', expired);
    expect(err.response.data.message).toBe('Wrong password');
    expect(expired).not.toHaveBeenCalled();
  });

  it('never signs out on a 5xx, even for an authenticated request', async () => {
    localStorage.setItem('driveaway_token', 'tok1');
    fetchMock.mockResolvedValueOnce(jsonResponse(503, { message: 'Waking up' }));
    const err = await api.get('/auth/me').catch((e) => e);
    expect(err.code).toBe('ERR_BAD_RESPONSE');
    expect(err.response.status).toBe(503);
    expect(localStorage.getItem('driveaway_token')).toBe('tok1');
  });

  it('gives network failures a friendly message and no status', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const err = await api.post('/bookings', {}).catch((e) => e);
    expect(err.code).toBe('ERR_NETWORK');
    expect(err.response.status).toBeUndefined();
    expect(err.response.data.message).toBe('Cannot reach the server. Check your connection and try again.');
  });

  it('surfaces a cancel as CanceledError without a response', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const pending = api.get('/cars', { signal: controller.signal }).catch((e) => e);
    controller.abort();
    const err = await pending;
    expect(err.code).toBe('ERR_CANCELED');
    expect(err.name).toBe('CanceledError');
    expect(err.response).toBeUndefined();
  });

  it('rejects at once for an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await api.get('/cars', { signal: controller.signal }).catch((e) => e);
    expect(err.code).toBe('ERR_CANCELED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('times out with ECONNABORTED and the friendly message', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    const pending = api.get('/health', { timeout: 3000 }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(3000);
    const err = await pending;
    expect(err.code).toBe('ECONNABORTED');
    expect(err.message).toBe('timeout of 3000ms exceeded');
    expect(err.response.data.message).toMatch(/Cannot reach the server/);
  });

  it('retries a refused GET until the sleeping server wakes', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const pending = api.get('/cars');
    await vi.advanceTimersByTimeAsync(10000);
    expect((await pending).data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up on a refused GET when the timeout runs out', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const pending = api.get('/cars').catch((e) => e);
    await vi.advanceTimersByTimeAsync(65000);
    expect((await pending).code).toBe('ECONNABORTED');
    const calls = fetchMock.mock.calls.length;
    expect(calls).toBeLessThan(12);
    await vi.advanceTimersByTimeAsync(65000);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it('stops retrying as soon as the caller cancels', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const controller = new AbortController();
    const pending = api.get('/cars', { signal: controller.signal }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect((await pending).code).toBe('ERR_CANCELED');
    await vi.advanceTimersByTimeAsync(65000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never resends a write, which the server may already have handled', async () => {
    vi.useFakeTimers();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await api.post('/bookings', { car: 'c1' }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(65000);
    expect(err.code).toBe('ERR_NETWORK');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails a GET at once when the device is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await api.get('/cars').catch((e) => e);
    vi.restoreAllMocks();
    expect(err.code).toBe('ERR_NETWORK');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses the 65 second default timeout', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', hangingFetch());
    let settled = false;
    const pending = api.get('/cars').catch((e) => { settled = true; return e; });
    await vi.advanceTimersByTimeAsync(64999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).code).toBe('ECONNABORTED');
  });
});
