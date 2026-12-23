import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));

/** M8.3 reply detection (optional Gmail metadata permission). Nothing here sends or drafts anything. */
export const repliesApi = {
  syncStatus: () => unwrap(http.get('/replies/sync-status')),
  /** trigger: 'manual' (your button) or 'on_open' (checks only if the last check is more than 15 minutes old) */
  sync: (trigger = 'manual') => unwrap(http.post('/replies/sync', { trigger }, { timeout: 120_000 })),
  list: (params) => unwrap(http.get('/replies', { params: clean(params) })),
  confirm: (id) => unwrap(http.post(`/replies/${id}/confirm`)),
  dismiss: (id) => unwrap(http.post(`/replies/${id}/dismiss`)),
};
