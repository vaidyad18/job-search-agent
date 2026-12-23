import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));

/** M8.4 campaign analytics: read-only. Your time zone goes with each request (decision 6). */
export const analyticsApi = {
  overview: (params) => unwrap(http.get('/analytics/overview', { params: clean(params) })),
  trends: (params) => unwrap(http.get('/analytics/trends', { params: clean(params) })),
  campaigns: (params) => unwrap(http.get('/analytics/campaigns', { params: clean(params) })),
};
