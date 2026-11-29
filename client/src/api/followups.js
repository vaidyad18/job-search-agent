import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));

export const followupsApi = {
  list: (params) => unwrap(http.get('/followups', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/followups/${id}`)),
  generate: (id, data = {}) => unwrap(http.post(`/followups/${id}/generate`, data, { timeout: 120_000 })),
  update: (id, data) => unwrap(http.patch(`/followups/${id}`, data)),
  dismissFlag: (id, text) => unwrap(http.post(`/followups/${id}/flags/dismiss`, { text })),
  approve: (id) => unwrap(http.post(`/followups/${id}/approve`)),
  send: (id, confirm_to) => unwrap(http.post(`/followups/${id}/send`, { confirm_to }, { timeout: 60_000 })),
  mark: (id, status, reason) => unwrap(http.post(`/followups/${id}/mark`, { status, reason })),
};
