import { http, unwrap } from './client.js';

const clean = (p) => Object.fromEntries(Object.entries(p || {}).filter(([, v]) => v !== '' && v != null));

/** M8.1 read-only outreach history. Entries never include message bodies, subjects, recipients or errors. */
export const timelineApi = {
  forContact: (contactId, { job_id, cursor, limit } = {}) => unwrap(http.get(`/contacts/${contactId}/timeline`, { params: clean({ job_id, cursor, limit }) })),
  forJob: (jobId, { contact_id, cursor, limit } = {}) => unwrap(http.get(`/jobs/${jobId}/outreach-timeline`, { params: clean({ contact_id, cursor, limit }) })),
  forCampaign: (jobId, { cursor, limit } = {}) => unwrap(http.get(`/jobs/${jobId}/campaign/timeline`, { params: clean({ cursor, limit }) })),
};
