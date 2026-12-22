import { http, unwrap } from './client.js';

export const systemApi = {
  health: () => unwrap(http.get('/health')),
  integrations: () => unwrap(http.get('/integrations/status')),
  aiHealth: () => unwrap(http.get('/system/ai/health')),
  getSettings: () => unwrap(http.get('/settings')),
  updateSettings: (patch) => unwrap(http.patch('/settings', patch)),
  dashboardJobs: () => unwrap(http.get('/dashboard/jobs')),
  dashboardOutreach: () => unwrap(http.get('/dashboard/outreach')),
  dashboardSummary: (params) => unwrap(http.get('/dashboard/summary', { params: Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null)) })),
};
