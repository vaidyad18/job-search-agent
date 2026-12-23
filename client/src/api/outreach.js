import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));
const AI = { timeout: 120_000 };

export const outreachApi = {
  list: (params) => unwrap(http.get('/outreach', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/outreach/${id}`)),
  generate: (data) => unwrap(http.post('/outreach/generate', data, AI)),
  regenerate: (id, data) => unwrap(http.post(`/outreach/${id}/regenerate`, data, AI)),
  saveContent: (id, data) => unwrap(http.put(`/outreach/${id}/content`, data)),
  restore: (id, versionId) => unwrap(http.post(`/outreach/${id}/versions/${versionId}/restore`)),
  dismissClaim: (id, claimId) => unwrap(http.post(`/outreach/${id}/claims/${claimId}/dismiss`)),
  approve: (id) => unwrap(http.post(`/outreach/${id}/approve`)),
  // M8.3: `extra` is { note, replied_at } (or a note string, as before)
  setStatus: (id, status, extra) => unwrap(http.post(`/outreach/${id}/status`, { status, ...(typeof extra === 'string' ? { note: extra } : clean(extra)) })),
  scheduleFollowup: (id, due_date) => unwrap(http.post(`/outreach/${id}/followups`, due_date ? { due_date } : {})),
  remove: (id) => unwrap(http.delete(`/outreach/${id}`)),
};
