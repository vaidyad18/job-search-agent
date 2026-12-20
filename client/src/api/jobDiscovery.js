import { http, unwrap } from './client.js';

/**
 * Automated job discovery (/api/job-discovery): followed job boards, preferences, manual runs and status.
 * Discovery only reads public job boards; nothing here contacts anyone or sends email.
 */
export const jobDiscoveryApi = {
  status: () => unwrap(http.get('/job-discovery/status')),
  runAll: () => unwrap(http.post('/job-discovery/run')),
  sources: () => unwrap(http.get('/job-discovery/sources')).then((r) => r.items),
  addSource: (data) => unwrap(http.post('/job-discovery/sources', data)),
  updateSource: (id, data) => unwrap(http.patch(`/job-discovery/sources/${id}`, data)),
  setEnabled: (id, enabled) => unwrap(http.post(`/job-discovery/sources/${id}/${enabled ? 'enable' : 'disable'}`)),
  deleteSource: (id) => unwrap(http.delete(`/job-discovery/sources/${id}`)),
  runSource: (id) => unwrap(http.post(`/job-discovery/sources/${id}/run`)),
  retrySource: (id) => unwrap(http.post(`/job-discovery/sources/${id}/retry`)),
  runs: (id, limit = 20) => unwrap(http.get(`/job-discovery/sources/${id}/runs`, { params: { limit } })).then((r) => r.items),
  preferences: () => unwrap(http.get('/job-discovery/preferences')),
  savePreferences: (data) => unwrap(http.put('/job-discovery/preferences', data)),
};
