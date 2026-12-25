/**
 * The app's API client: a small fetch wrapper that replaced axios (about a quarter of the entry
 * bundle). It keeps the slice of axios's interface the app uses, so call sites read the same:
 *   api.get(url, config) / api.delete(url, config) / api.post|put|patch(url, data, config)
 *   config: { params, headers, signal, timeout, responseType: 'json' | 'blob' }
 * Each resolves with { data, status, headers } for a 2xx answer. Failures reject with an Error
 * shaped like axios's: `response` ({ status, data, headers }) when the server answered, `code`
 * ('ERR_CANCELED', 'ECONNABORTED', 'ERR_NETWORK', 'ERR_BAD_REQUEST', 'ERR_BAD_RESPONSE') and `config`.
 */

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';
// The API sleeps on Render's free plan and can take about a minute to wake, so wait that long
const DEFAULT_TIMEOUT_MS = 65000;
// While it sleeps, Render's edge may also refuse a request at once (a 429 page without CORS headers,
// which fetch reports as a network error). Reads are retried after these waits, the last one
// repeating, until the request's timeout runs out.
const RETRY_DELAYS_MS = [2000, 4000, 8000];
const TOKEN_KEY = 'driveaway_token';
const USER_KEY = 'driveaway_user';
const NETWORK_MESSAGE = 'Cannot reach the server. Check your connection and try again.';

const isAbsolute = (url) => /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url);
const joinURL = (base, url) => (
  isAbsolute(url) || !url ? url || base : `${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`
);

const encodeValue = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

/** Query string the way axios builds it: undefined/null skipped, arrays as key[]=a&key[]=b. */
export const serializeParams = (params) => {
  if (!params) return '';
  const parts = [];
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    const name = Array.isArray(value) ? `${key}[]` : key;
    (Array.isArray(value) ? value : [value]).forEach((item) => {
      if (item === undefined || item === null) return;
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(encodeValue(item))}`);
    });
  });
  return parts.join('&');
};

const withParams = (url, params) => {
  const query = serializeParams(params);
  if (!query) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
};

const removeHeader = (headers, name) => {
  Object.keys(headers).forEach((key) => {
    if (key.toLowerCase() === name) delete headers[key];
  });
};

const hasHeader = (headers, name) => Object.keys(headers).some((key) => key.toLowerCase() === name);

/** Body and headers to send: plain objects go as JSON; FormData goes as-is so the browser sets the boundary. */
const buildBody = (data, headers) => {
  if (data === undefined || data === null) return undefined;
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    // A hand-set multipart Content-Type has no boundary and would break the upload
    removeHeader(headers, 'content-type');
    return data;
  }
  const passThrough = typeof data === 'string'
    || (typeof Blob !== 'undefined' && data instanceof Blob)
    || (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams);
  if (passThrough) return data;
  if (!hasHeader(headers, 'content-type')) headers['Content-Type'] = 'application/json';
  return JSON.stringify(data);
};

const parseBody = async (res, responseType) => {
  if (responseType === 'blob') return res.blob();
  const text = await res.text();
  if (!text) return '';
  try {
    return JSON.parse(text);
  } catch {
    // Not JSON (an HTML error page from a proxy, say): hand back the text, as axios does
    return text;
  }
};

const headersToObject = (headers) => {
  const out = {};
  headers?.forEach?.((value, key) => { out[key.toLowerCase()] = value; });
  return out;
};

const makeError = (message, code, config, response) => {
  const error = new Error(message);
  error.code = code;
  error.config = config;
  if (response) error.response = response;
  if (code === 'ERR_CANCELED') error.name = 'CanceledError';
  return error;
};

/**
 * On 401 for an authenticated request, the session has expired: clear it and tell AuthContext.
 * Timeouts, network errors and 5xx never sign anyone out.
 */
const handleUnauthorized = (error) => {
  const sent = error.config?.headers?.Authorization;
  if (error.response?.status !== 401 || !sent) return;
  const current = localStorage.getItem(TOKEN_KEY);
  // A late 401 for a token that has since been replaced (new sign-in, password change) is ignored
  if (current && sent === `Bearer ${current}`) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    window.dispatchEvent(new Event('driveaway:auth-expired'));
  }
};

const rejectWith = (error) => {
  handleUnauthorized(error);
  if (!error.response && error.code !== 'ERR_CANCELED') {
    error.response = { data: { message: NETWORK_MESSAGE } };
  }
  return Promise.reject(error);
};

/** Waits before a retry; rejects at once when the request is cancelled or times out. */
const waitUnlessAborted = (ms, signal) => new Promise((resolve, reject) => {
  const onAbort = () => {
    clearTimeout(timer);
    reject(new Error('aborted'));
  };
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

/** fetch, retried on network errors for GET only: a write may have reached the server already. */
const fetchWithRetry = async (url, init) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (init.method !== 'GET' || init.signal.aborted || navigator.onLine === false) throw err;
      await waitUnlessAborted(RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)], init.signal);
    }
  }
};

async function request(method, url, data, config = {}) {
  const { params, signal, responseType = 'json', timeout = DEFAULT_TIMEOUT_MS } = config;
  const headers = { Accept: 'application/json, text/plain, */*', ...config.headers };
  // Attach the JWT token to every request
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  const fullURL = withParams(joinURL(BASE_URL, url), params);
  const body = buildBody(data, headers);
  const errorConfig = { url, method, headers, params };

  if (signal?.aborted) return rejectWith(makeError('canceled', 'ERR_CANCELED', errorConfig));

  // One controller carries both the caller's cancel and our timeout (AbortSignal.any is too new to rely on)
  const controller = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = timeout > 0
    ? setTimeout(() => { timedOut = true; controller.abort(); }, timeout)
    : null;

  try {
    const res = await fetchWithRetry(fullURL, { method: method.toUpperCase(), headers, body, signal: controller.signal });
    const response = {
      data: await parseBody(res, responseType),
      status: res.status,
      statusText: res.statusText,
      headers: headersToObject(res.headers),
    };
    if (res.ok) return response;
    const code = res.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST';
    return rejectWith(makeError(`Request failed with status code ${res.status}`, code, errorConfig, response));
  } catch (err) {
    if (timedOut) return rejectWith(makeError(`timeout of ${timeout}ms exceeded`, 'ECONNABORTED', errorConfig));
    if (signal?.aborted) return rejectWith(makeError('canceled', 'ERR_CANCELED', errorConfig));
    const error = makeError(err?.message || 'Network Error', 'ERR_NETWORK', errorConfig);
    error.cause = err;
    return rejectWith(error);
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

const api = {
  get: (url, config) => request('get', url, undefined, config),
  delete: (url, config) => request('delete', url, undefined, config),
  post: (url, data, config) => request('post', url, data, config),
  put: (url, data, config) => request('put', url, data, config),
  patch: (url, data, config) => request('patch', url, data, config),
};

export default api;
