import { http, unwrap } from './client.js';

const clean = (params) => Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null));

/**
 * Job Feed (/api/job-feed). One job, editing, URL extraction and deletion reuse jobsApi (/api/jobs).
 * Nothing here contacts anyone or sends email.
 */
export const jobFeedApi = {
  list: (params) => unwrap(http.get('/job-feed', { params: clean(params) })),
  add: (data) => unwrap(http.post('/job-feed', data)),
  action: (id, action) => unwrap(http.post(`/job-feed/${id}/${action}`)),
  track: (id) => unwrap(http.post(`/job-feed/${id}/track`)),
  /** The deterministic relevance score and its explanation (no AI, nothing leaves the server). */
  match: (id) => unwrap(http.get(`/job-feed/${id}/match`)),
};
