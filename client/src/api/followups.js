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
  // M8.2 (your time zone goes with each request; times are ISO 8601 with a zone)
  section: (params) => unwrap(http.get('/followups', { params: clean(params) })),
  summary: (params) => unwrap(http.get('/followups/summary', { params: clean(params) })),
  reschedule: (id, due_at, tz) => unwrap(http.patch(`/followups/${id}`, { due_at, tz })),
  snooze: (id, { days, until }, tz) => unwrap(http.post(`/followups/${id}/snooze`, clean({ days, until, tz }))),
  reopen: (id, due_at, tz) => unwrap(http.post(`/followups/${id}/reopen`, clean({ due_at, tz }))),
  schedule: (outreachId, due_at, tz) => unwrap(http.post(`/outreach/${outreachId}/followups`, { due_at, tz })),
};
