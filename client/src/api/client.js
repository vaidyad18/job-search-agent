import axios from 'axios';

export const http = axios.create({
  baseURL: '/api',
  timeout: 60_000,
  headers: { 'X-Requested-With': 'job-agent' }, // required by the backend CSRF guard
});

/** Normalised error: { status, code, message, details } */
export function toApiError(err) {
  const body = err?.response?.data?.error;
  return {
    status: err?.response?.status ?? 0,
    code: body?.code ?? (err?.code === 'ECONNABORTED' ? 'TIMEOUT' : 'NETWORK_ERROR'),
    message: body?.message ?? (err?.response ? 'Request failed' : 'Cannot reach the server. Is the backend running?'),
    details: body?.details,
  };
}

// ---- Sign-in support ----
// The session itself is an HttpOnly cookie the browser sends automatically (JavaScript never sees it). The CSRF token
// that goes with it is kept in memory only and sent on state-changing requests.
const SAFE_METHODS = new Set(['get', 'head', 'options']);
let csrfToken = null;
let onAuthRequired = null;

export const setCsrfToken = (token) => {
  csrfToken = typeof token === 'string' && token ? token : null;
};
/** Called when the server says the session is missing or expired (401 AUTH_REQUIRED). */
export const setAuthRequiredHandler = (fn) => {
  onAuthRequired = typeof fn === 'function' ? fn : null;
};

/** Adds X-CSRF-Token to state-changing requests (exported for tests). */
export function withCsrf(config) {
  if (csrfToken && !SAFE_METHODS.has(String(config.method || 'get').toLowerCase())) {
    config.headers = config.headers || {};
    if (typeof config.headers.set === 'function') config.headers.set('X-CSRF-Token', csrfToken);
    else config.headers['X-CSRF-Token'] = csrfToken;
  }
  return config;
}

/** Normalises the error and signals an expired session (exported for tests). */
export function handleResponseError(err) {
  const apiError = toApiError(err);
  if (apiError.status === 401 && apiError.code === 'AUTH_REQUIRED') {
    csrfToken = null;
    onAuthRequired?.();
  }
  return Promise.reject(apiError);
}

http.interceptors.request.use(withCsrf);
http.interceptors.response.use((res) => res, handleResponseError);

export const unwrap = (p) => p.then((r) => r.data);
