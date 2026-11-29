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

http.interceptors.response.use(
  (res) => res,
  (err) => Promise.reject(toApiError(err))
);

export const unwrap = (p) => p.then((r) => r.data);
