import { http, unwrap } from './client.js';

const clean = (params) => Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null));

export const jobsApi = {
  fetchDescription: (url) => unwrap(http.post('/jobs/fetch-description', { url }, { timeout: 60_000 })),
  extract: (input) => unwrap(http.post('/jobs/extract', input, { timeout: 120_000 })),
  list: (params) => unwrap(http.get('/jobs', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/jobs/${id}`)),
  create: (data) => unwrap(http.post('/jobs', data)),
  update: (id, data) => unwrap(http.patch(`/jobs/${id}`, data)),
  remove: (id) => unwrap(http.delete(`/jobs/${id}`)),
  addDescription: (id, description) => unwrap(http.post(`/jobs/${id}/description`, { description }, { timeout: 120_000 })),
  application: (id) => unwrap(http.get(`/jobs/${id}/application`)),
};

export const companiesApi = {
  list: (params) => unwrap(http.get('/companies', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/companies/${id}`)),
  update: (id, data) => unwrap(http.patch(`/companies/${id}`, data)),
};

export const applicationsApi = {
  list: (params) => unwrap(http.get('/applications', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/applications/${id}`)),
  update: (id, data) => unwrap(http.patch(`/applications/${id}`, data)),
  addInterview: (id, data) => unwrap(http.post(`/applications/${id}/interviews`, data)),
  deleteInterview: (id) => unwrap(http.delete(`/interviews/${id}`)),
};
