import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { makePdf } from './fixtures.js';
import { getAiProvider } from '../src/ai/index.js';
import { extractContactDetails, redactPersonalDetails } from '../src/services/profile/resumeParser.js';

const RESUME_LINES = [
  'Jane Doe',
  'jane.doe@example.com | +91 98765 43210 | linkedin.com/in/jane-doe | github.com/janedoe',
  'Software Engineer Intern, Acme Corp, Jan 2024 - Jun 2024',
  'Built REST APIs in Node.js and Express serving 10k daily users',
  'Skills: JavaScript, React, Node.js, MySQL, Python',
];

describe('profile basics and sections', () => {
  it('returns an empty profile and updates basics', async () => {
    let res = await api.get('/api/profile');
    expect(res.status).toBe(200);
    expect(res.body.skills).toEqual([]);
    res = await api.patch('/api/profile/basics').send({ full_name: 'Jane Doe', preferred_roles: ['Backend Engineer'], experience_level: 'fresher' });
    expect(res.status).toBe(200);
    expect(res.body.preferred_roles).toEqual(['Backend Engineer']);
    res = await api.patch('/api/profile/basics').send({ headline: 'Backend dev' });
    expect(res.body.preferred_roles).toEqual(['Backend Engineer']); // omitted fields untouched
    res = await api.patch('/api/profile/basics').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
  });

  it('CRUDs experiences with JSON fields', async () => {
    let res = await api.post('/api/profile/experiences').send({ type: 'internship', company: 'Acme', title: 'SWE Intern', bullets: ['Built APIs'], technologies: ['Node.js'] });
    expect(res.status).toBe(201);
    const id = res.body.id;
    expect(res.body.bullets).toEqual(['Built APIs']);
    res = await api.patch(`/api/profile/experiences/${id}`).send({ title: 'Software Engineering Intern' });
    expect(res.body.title).toBe('Software Engineering Intern');
    expect(res.body.bullets).toEqual(['Built APIs']);
    res = await api.delete(`/api/profile/experiences/${id}`);
    expect(res.status).toBe(204);
    res = await api.delete(`/api/profile/experiences/${id}`);
    expect(res.status).toBe(404);
  });

  it('rejects duplicate skills (case-insensitive) and unknown sections', async () => {
    expect((await api.post('/api/profile/skills').send({ name: 'React' })).status).toBe(201);
    expect((await api.post('/api/profile/skills').send({ name: 'react' })).status).toBe(409);
    expect((await api.get('/api/profile/hobbies')).status).toBe(400);
  });

  it('validates project URLs', async () => {
    const res = await api.post('/api/profile/projects').send({ name: 'X', url: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
  });
});

describe('resume upload and extraction', () => {
  it('uploads a PDF and extracts text', async () => {
    const res = await api.post('/api/profile/resumes').attach('resume', makePdf(RESUME_LINES), 'resume.pdf');
    expect(res.status).toBe(201);
    expect(res.body.extracted_text).toContain('Jane Doe');
    expect(res.body.is_active).toBeTruthy();
    expect(res.body.stored_path).toBeUndefined();
    const list = await api.get('/api/profile/resumes');
    expect(list.body).toHaveLength(1);
    const file = await api.get(`/api/profile/resumes/${res.body.id}/file`);
    expect(file.status).toBe(200);
  });

  it('rejects files that are not really PDF/DOCX/TXT', async () => {
    const res = await api.post('/api/profile/resumes').attach('resume', Buffer.from('MZ\x90\x00binary'), 'resume.pdf');
    expect(res.status).toBe(400);
  });

  it('requires AI data consent before extraction', async () => {
    const up = await api.post('/api/profile/resumes').attach('resume', Buffer.from(RESUME_LINES.join('\n')), 'resume.txt');
    const res = await api.post(`/api/profile/resumes/${up.body.id}/extract`);
    expect(res.status).toBe(412);
    expect(res.body.error.code).toBe('AI_CONSENT_REQUIRED');
  });

  it('extracts a proposal via AI (mock) with contact details redacted, then imports it', async () => {
    await api.patch('/api/settings').send({ ai_data_consent: true });
    const up = await api.post('/api/profile/resumes').attach('resume', Buffer.from(RESUME_LINES.join('\n')), 'resume.txt');
    const ai = getAiProvider();
    ai.enqueue({
      basics: { full_name: 'Jane Doe', headline: null, summary: null, location: null },
      skills: [{ name: 'JavaScript', category: 'language' }, { name: 'React', category: 'framework' }],
      experiences: [{ type: 'internship', company: 'Acme Corp', title: 'Software Engineer Intern', start_date: '2024-01', end_date: '2024-06', bullets: ['Built REST APIs in Node.js and Express serving 10k daily users'], technologies: ['Node.js'] }],
      projects: [{ name: 'Bad URL project', url: 'not a url', technologies: [], bullets: [] }],
      education: [{ institution: null }], // invalid: dropped
      achievements: [],
    });
    const res = await api.post(`/api/profile/resumes/${up.body.id}/extract`);
    expect(res.status).toBe(200);
    // Contact details come from local regex, and were not sent to the AI provider
    expect(res.body.basics.email).toBe('jane.doe@example.com');
    expect(ai.calls[0].prompt).not.toContain('jane.doe@example.com');
    expect(ai.calls[0].prompt).not.toContain('98765');
    expect(res.body.projects[0].url).toBeNull();
    expect(res.body.education).toHaveLength(0);
    // Nothing saved yet
    expect((await api.get('/api/profile')).body.skills).toHaveLength(0);

    let imp = await api.post('/api/profile/import').send({ mode: 'merge', ...res.body });
    expect(imp.status).toBe(200);
    expect(imp.body.summary.skills).toBe(2);
    // Re-import in merge mode is idempotent
    imp = await api.post('/api/profile/import').send({ mode: 'merge', ...res.body });
    expect(imp.body.summary.skills).toBe(0);
    expect(imp.body.profile.experiences).toHaveLength(1);
  });

  it('retries once on malformed AI JSON, then fails cleanly', async () => {
    await api.patch('/api/settings').send({ ai_data_consent: true });
    const up = await api.post('/api/profile/resumes').attach('resume', Buffer.from(RESUME_LINES.join('\n')), 'resume.txt');
    const ai = getAiProvider();
    ai.enqueue('not json');
    ai.enqueue('still not json');
    const res = await api.post(`/api/profile/resumes/${up.body.id}/extract`);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AI_INVALID_OUTPUT');
  });
});

describe('resume parser helpers', () => {
  it('extracts and redacts contact details', () => {
    const text = RESUME_LINES.join('\n');
    const d = extractContactDetails(text);
    expect(d.email).toBe('jane.doe@example.com');
    expect(d.phone).toContain('98765');
    expect(d.links.map((l) => l.label)).toEqual(expect.arrayContaining(['LinkedIn', 'GitHub']));
    const red = redactPersonalDetails(text);
    expect(red).not.toContain('jane.doe@example.com');
    expect(red).toContain('Jan 2024 - Jun 2024');
  });
});
