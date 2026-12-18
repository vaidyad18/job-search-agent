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

describe('dashboard: per-job progress and email outreach', () => {
  it('counts only stored rows, and reports each email send outcome without retrying anything', async () => {
    const { getDb } = await import('../src/db/connection.js');
    const { goodDraft } = await import('./outreachHelpers.js');
    const { job, contact } = await seedOutreach();
    const { body: other } = await api.post('/api/jobs').send({ title: 'Data Analyst', company: { name: 'Globex' }, job_url: 'https://globex.com/2' });

    getAiProvider().enqueue(goodDraft);
    const { body: o } = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    await api.post(`/api/outreach/${o.id}/approve`);

    let jobs = (await api.get('/api/dashboard/jobs')).body;
    expect(jobs.find((j) => j.id === other.id)).toMatchObject({ people: 0, drafts: 0, emails_sent: 0, replies: 0, followups_due: 0 });
    expect(jobs.find((j) => j.id === job.id)).toMatchObject({ title: 'Backend Engineer', company_name: 'Acme', people: 1, drafts: 1, emails_sent: 0, replies: 0, followups_due: 0 });

    // A definite failure is reported as failed, with its error.
    const db = getDb();
    await db('email_messages').insert({ outreach_id: o.id, idempotency_key: `outreach:${o.id}:initial:failed:1`, to_email: 'priya@acme.com', body: 'x', status: 'failed', error: 'Gmail rejected the message' });
    let rows = (await api.get('/api/dashboard/outreach')).body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: o.id, status: 'approved', contact_name: 'Priya Sharma', contact_email: 'priya@acme.com', job_title: 'Backend Engineer', last_send_status: 'failed', last_send_error: 'Gmail rejected the message', next_followup_due: null });

    // Then a successful send with a follow-up that is now due.
    await db('email_messages').insert({ outreach_id: o.id, idempotency_key: `outreach:${o.id}:initial`, to_email: 'priya@acme.com', body: 'x', status: 'sent', sent_at: db.fn.now() });
    await db('outreach').where({ id: o.id }).update({ status: 'sent', sent_at: db.fn.now() });
    await db('followups').insert({ outreach_id: o.id, sequence_no: 1, due_date: '2000-01-01', status: 'pending' });
    rows = (await api.get('/api/dashboard/outreach')).body;
    expect(rows[0]).toMatchObject({ status: 'sent', last_send_status: 'sent', next_followup_due: '2000-01-01', followups_sent: 0 });
    jobs = (await api.get('/api/dashboard/jobs')).body;
    expect(jobs.find((j) => j.id === job.id)).toMatchObject({ drafts: 0, emails_sent: 1, followups_due: 1, replies: 0 });

    // A reply is only counted once the user records it.
    await api.post(`/api/outreach/${o.id}/status`).send({ status: 'replied' });
    jobs = (await api.get('/api/dashboard/jobs')).body;
    expect(jobs.find((j) => j.id === job.id)).toMatchObject({ replies: 1, followups_due: 0 });
    expect((await api.get('/api/dashboard/outreach')).body[0].status).toBe('replied');
    expect((await db('email_messages').count({ n: '*' }).first()).n).toBe(2); // nothing was sent or retried by reading
  });
});
