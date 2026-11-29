import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { getAiProvider } from '../src/ai/index.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { checkClaims } from '../src/services/outreach/guardrail.js';

const gen = (job, contact, over = {}) => api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach', ...over });

describe('outreach generation', () => {
  it('generates a grounded draft, approves it, and prevents duplicates', async () => {
    const { job, contact } = await seedOutreach();
    const ai = getAiProvider();
    ai.enqueue(goodDraft);
    let res = await gen(job, contact);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('draft');
    expect(res.body.open_claims).toBe(0);
    expect(res.body.claims.some((c) => c.evidence_ref?.startsWith('P3'))).toBe(true);
    expect(res.body.versions).toHaveLength(1);
    // prompt contains only profile facts, and the facts are numbered
    expect(ai.calls[0].prompt).toContain('P1. Name: Jane Doe');
    expect(ai.calls[0].system).toMatch(/Never invent/);

    res = await api.post(`/api/outreach/${res.body.id}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('approved');

    res = await gen(job, contact);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_OUTREACH');
  });

  it('flags fabricated claims and blocks approval until resolved', async () => {
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue({
      subject: 'Hello from Jane',
      body: 'Hi Priya,\n\nGreat to reconnect after we met at the conference. At Initech I improved latency by 45% and have 3 years of Kubernetes experience.\n\nThanks,\nJane',
      claims: [{ text: 'Worked at Initech', source: 'profile', ref: 'P99' }],
    });
    let res = await gen(job, contact);
    const flags = res.body.claims.filter((c) => c.status === 'unsupported').map((c) => c.claim_text).join(' | ');
    expect(flags).toMatch(/prior interaction/);
    expect(flags).toMatch(/45%/);
    expect(flags).toMatch(/Kubernetes/);
    expect(flags).toMatch(/Initech/);
    expect(flags).toMatch(/no matching fact/);
    const id = res.body.id;
    expect((await api.post(`/api/outreach/${id}/approve`)).body.error.code).toBe('UNSUPPORTED_CLAIMS');

    // Editing fixes the text; guardrail re-runs on the edit
    res = await api.put(`/api/outreach/${id}/content`).send({ subject: 'Backend Engineer role', body: 'Hi Priya,\n\nI built REST APIs serving 10k daily users during my internship at Globex using Node.js.\n\nThanks,\nJane' });
    expect(res.body.open_claims).toBe(0);
    expect(res.body.versions.map((v) => v.origin)).toEqual(['edit', 'ai']);
    expect((await api.post(`/api/outreach/${id}/approve`)).status).toBe(200);

    // Editing an approved message sends it back to draft
    res = await api.put(`/api/outreach/${id}/content`).send({ subject: 'Backend Engineer role', body: 'Hi Priya, short version. Thanks, Jane' });
    expect(res.body.status).toBe('draft');
  });

  it('dismissing a flag records it and allows approval', async () => {
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue({ ...goodDraft, body: goodDraft.body.replace('PostgreSQL regularly', 'PostgreSQL and Kubernetes regularly') });
    let res = await gen(job, contact);
    const flag = res.body.claims.find((c) => c.status === 'unsupported');
    expect(flag.claim_text).toMatch(/Kubernetes/);
    res = await api.post(`/api/outreach/${res.body.id}/claims/${flag.id}/dismiss`);
    expect(res.body.open_claims).toBe(0);
    expect(res.body.events.some((e) => e.event_type === 'claim_dismissed')).toBe(true);
    expect((await api.post(`/api/outreach/${res.body.id}/approve`)).status).toBe(200);
  });

  it('regenerates with a new tone and keeps history; restores an old version', async () => {
    const { job, contact } = await seedOutreach();
    const ai = getAiProvider();
    ai.enqueue(goodDraft);
    const { body: o } = await gen(job, contact);
    ai.enqueue({ ...goodDraft, body: goodDraft.body.replace('Hi Priya', 'Hey Priya') });
    let res = await api.post(`/api/outreach/${o.id}/regenerate`).send({ tone: 'friendly' });
    expect(res.body.tone).toBe('friendly');
    expect(res.body.body).toMatch(/^Hey Priya/);
    expect(ai.calls[1].prompt).toContain('Earlier draft');
    const first = res.body.versions.find((v) => v.origin === 'ai');
    res = await api.post(`/api/outreach/${o.id}/versions/${first.id}/restore`);
    expect(res.body.body).toMatch(/^Hi Priya/);
    expect(res.body.versions).toHaveLength(3);
  });

  it('requires AI consent and a non-empty profile; validates channel/type', async () => {
    const { job, contact } = await seedOutreach();
    await api.patch('/api/settings').send({ ai_data_consent: false });
    expect((await gen(job, contact)).body.error.code).toBe('AI_CONSENT_REQUIRED');
    await api.patch('/api/settings').send({ ai_data_consent: true });
    expect((await gen(job, contact, { channel: 'email', message_type: 'linkedin_connection' })).status).toBe(400);
  });

  it('enforces LinkedIn connection note length on approval', async () => {
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue({ subject: null, body: `Hi Priya, ${'I build Node.js APIs. '.repeat(20)}Jane`, claims: [] });
    const { body: o } = await gen(job, contact, { channel: 'linkedin', message_type: 'linkedin_connection' });
    expect(o.subject).toBeNull();
    expect(o.warnings.join(' ')).toMatch(/characters/);
    expect((await api.post(`/api/outreach/${o.id}/approve`)).status).toBe(400);
  });

  it('warns when the contact was already contacted for another job; lists and filters', async () => {
    const { job, contact } = await seedOutreach();
    const { body: job2 } = await api.post('/api/jobs').send({ title: 'Platform Engineer', description: 'Node.js', company: { name: 'Acme' }, job_url: 'https://acme.com/jobs/10' });
    await api.post(`/api/jobs/${job2.id}/contacts`).send({ contact_id: contact.id });
    getAiProvider().enqueue(goodDraft);
    await gen(job, contact);
    getAiProvider().enqueue({ ...goodDraft, body: goodDraft.body.replace('Backend Engineer', 'Platform Engineer') });
    const { body: o2 } = await gen(job2, contact);
    expect(o2.other_outreach_to_contact).toHaveLength(1);
    expect((await api.get('/api/outreach?status=draft&channel=email')).body).toHaveLength(2);
    expect((await api.get(`/api/outreach?job_id=${job2.id}`)).body).toHaveLength(1);
    expect((await api.delete(`/api/outreach/${o2.id}`)).status).toBe(204);
  });
});

describe('guardrail unit', () => {
  const facts = { P: ['Name: Jane Doe', 'Skills: React', 'Role: Intern at Globex; served 2,000 users'], J: ['Company: Acme', 'Role: Frontend Engineer'], C: ['Name: Priya Sharma'] };
  it('accepts grounded text and ignores meeting-length numbers', () => {
    const r = checkClaims({ subject: 'Frontend Engineer at Acme', body: 'Hi Priya,\nAt Globex I built React apps for 2,000 users. Open to a 15-minute chat?\nThanks,\nJane', facts, skillsInProfile: ['React'], contextNames: ['Acme', 'Priya Sharma', 'Jane Doe'] });
    expect(r.filter((c) => c.status === 'unsupported')).toEqual([]);
  });
});
