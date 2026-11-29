import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));

export const contactsApi = {
  list: (params) => unwrap(http.get('/contacts', { params: clean(params) })),
  get: (id) => unwrap(http.get(`/contacts/${id}`)),
  create: (data) => unwrap(http.post('/contacts', data)),
  update: (id, data) => unwrap(http.patch(`/contacts/${id}`, data)),
  review: (id, review_status) => unwrap(http.post(`/contacts/${id}/review`, { review_status })),
  remove: (id) => unwrap(http.delete(`/contacts/${id}`)),
  forJob: (jobId) => unwrap(http.get(`/jobs/${jobId}/contacts`)),
  link: (jobId, contact_id) => unwrap(http.post(`/jobs/${jobId}/contacts`, { contact_id })),
  unlink: (jobId, contactId) => unwrap(http.delete(`/jobs/${jobId}/contacts/${contactId}`)),
  discover: (jobId, sources) => unwrap(http.post(`/jobs/${jobId}/discover`, { sources }, { timeout: 180_000 })),
  sources: () => unwrap(http.get('/discovery/sources')),
};
