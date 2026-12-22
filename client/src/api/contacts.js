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
  discover: (jobId, options) => unwrap(http.post(`/jobs/${jobId}/discover`, options, { timeout: 300_000 })),
  sources: () => unwrap(http.get('/discovery/sources')),
  // M7.3 per-contact provider actions: preview (what would be sent; no call, no charge), then run after you confirm.
  findEmailPreview: (id, provider) => unwrap(http.get(`/contacts/${id}/find-email`, { params: { provider } })),
  findEmail: (id, provider) => unwrap(http.post(`/contacts/${id}/find-email`, { provider, confirm: true }, { timeout: 60_000 })),
  deliverabilityPreview: (id, provider) => unwrap(http.get(`/contacts/${id}/check-deliverability`, { params: { provider } })),
  checkDeliverability: (id, provider) => unwrap(http.post(`/contacts/${id}/check-deliverability`, { provider, confirm: true }, { timeout: 60_000 })),
};
