import { http, unwrap } from './client.js';

export const systemApi = {
  health: () => unwrap(http.get('/health')),
  integrations: () => unwrap(http.get('/integrations/status')),
  getSettings: () => unwrap(http.get('/settings')),
  updateSettings: (patch) => unwrap(http.patch('/settings', patch)),
  dashboardSummary: () => unwrap(http.get('/dashboard/summary')),
};
