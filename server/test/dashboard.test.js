import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { getAiProvider } from '../src/ai/index.js';
import { seedOutreach } from './outreachHelpers.js';

describe('dashboard', () => {
  it('aggregates stats, pipeline and funnel, and applies filters', async () => {
    const { job, contact } = await seedOutreach();
    await api.post('/api/jobs').send({ title: 'Data Analyst', company: { name: 'Globex' }, job_url: 'https://globex.com/1' });
    await api.patch(`/api/applications/${job.application_id}`).send({ status: 'interviewing' });
    await api.post(`/api/applications/${job.application_id}/interviews`).send({ scheduled_at: '2099-05-01T10:00', round: 'Tech' });
    getAiProvider().enqueue({ subject: null, body: 'Hi Priya, I build Node.js APIs and saw the Backend Engineer role at Acme. Jane', claims: [] });
    const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'linkedin', message_type: 'linkedin_connection' });
    await api.post(`/api/outreach/${o.id}/approve`);
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'sent' });
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied' });

    let { body } = await api.get('/api/dashboard/summary');
    expect(body.stats).toMatchObject({ jobs: 2, applications: 2, applied: 1, contacts: 1, linkedinSent: 1, replies: 1, interviews: 1, recruitersContacted: 1 });
    expect(body.pipeline.find((p) => p.status === 'interviewing').count).toBe(1);
    expect(body.funnel.map((x) => x.count)).toEqual([1, 1, 1, 1]);
    expect(body.upcomingInterviews).toHaveLength(1);

    ({ body } = await api.get(`/api/dashboard/summary?company_id=${job.company_id}`));
    expect(body.stats.jobs).toBe(1);
    ({ body } = await api.get('/api/dashboard/summary?search=analyst'));
    expect(body.stats).toMatchObject({ jobs: 1, replies: 0, contacts: 0 });
    ({ body } = await api.get('/api/dashboard/summary?channel=email'));
    expect(body.stats.linkedinSent).toBe(0);
    ({ body } = await api.get('/api/dashboard/summary?from=2099-01-01'));
    expect(body.stats.jobs).toBe(0);
    expect((await api.get('/api/dashboard/summary?application_status=bogus')).status).toBe(400);
  });
});
