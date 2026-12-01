import { http, unwrap } from './client.js';

const AI = { timeout: 300_000 };
export const campaignsApi = {
  get: (jobId) => unwrap(http.get(`/jobs/${jobId}/campaign`)),
  prepare: (jobId, data) => unwrap(http.post(`/jobs/${jobId}/campaign/prepare`, data, AI)),
  approveDrafts: (jobId) => unwrap(http.post(`/jobs/${jobId}/campaign/approve-drafts`)),
  start: (jobId, data) => unwrap(http.post(`/jobs/${jobId}/campaign/start`, data, { timeout: 120_000 })),
  action: (ccId, action, note) => unwrap(http.post(`/campaign-contacts/${ccId}/action`, { action, note }, AI)),
  sendEmail: (ccId, confirm_to) => unwrap(http.post(`/campaign-contacts/${ccId}/send-email`, { confirm_to }, { timeout: 60_000 })),
};
