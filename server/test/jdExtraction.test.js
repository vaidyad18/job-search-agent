import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { getAiProvider } from '../src/ai/index.js';
import { parseSections } from '../src/services/jobs/sections.js';
import { detectSalary, detectEducation, detectWorkMode, inferSeniority } from '../src/services/jobs/facts.js';

const STRUCTURED_JD = `Senior Backend Engineer
Acme Payments is hiring a Senior Backend Engineer for the Payments Platform team in Bengaluru (Hybrid).

What you'll do:
- Design and build high-throughput payment APIs in Go and PostgreSQL
- Own services end to end, from design to on-call
- Mentor engineers on the team

Requirements:
- 5+ years of backend development experience
- Strong experience with Go or Java, PostgreSQL and Kafka
- Experience running services on AWS with Kubernetes

Nice to have:
- Experience with Terraform
- Payments domain knowledge

Education:
- Bachelor's degree in Computer Science or equivalent

Benefits:
- Health insurance for family
- Learning budget

Compensation: ₹35 LPA - ₹50 LPA. Full-time.
Questions? Email hiring@acmepay.com`;

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async () => new Response('nf', { status: 404 }) });
  getAiProvider().configured = true;
});

describe('JD extraction without AI (rules + sections)', () => {
  it('fills most fields from a headed JD and labels provenance', async () => {
    getAiProvider().configured = false;
    const { body } = await api.post('/api/jobs/extract').send({ text: STRUCTURED_JD });
    const d = body.draft;
    expect(d.title).toBe('Senior Backend Engineer');
    expect(d.company.name).toBe('Acme Payments');
    expect(d.location).toBe('Bengaluru');
    expect(d.responsibilities).toHaveLength(3);
    expect(d.qualifications[0]).toMatch(/5\+ years/);
    expect(d.benefits).toEqual(['Health insurance for family', 'Learning budget']);
    expect(d.education_requirements[0]).toMatch(/Bachelor/);
    expect(d).toMatchObject({ salary_min: 3500000, salary_max: 5000000, salary_currency: 'INR', salary_period: 'year', workplace_type: 'hybrid', employment_type: 'full_time', experience_min: 5 });
    expect(d.required_skills).toEqual(expect.arrayContaining(['Go', 'PostgreSQL', 'Kafka', 'AWS', 'Kubernetes']));
    expect(d.required_skills).not.toContain('Terraform');
    expect(d.nice_to_have_skills).toContain('Terraform');
    expect(d.hiring_contacts).toEqual([{ name: null, title: null, email: 'hiring@acmepay.com', linkedin_url: null }]);
    expect(d.seniority_level).toBe('senior');
    expect(d.original_description).toBe(STRUCTURED_JD);
    const m = d.field_meta;
    expect(m.salary_min).toMatchObject({ status: 'explicit', source: 'jd_text' });
    expect(m.seniority_level.status).toBe('inferred');
    expect(m.department.status).toBe('not_found');
  });

  it('marks missing facts as not_found instead of guessing', async () => {
    getAiProvider().configured = false;
    const { body } = await api.post('/api/jobs/extract').send({ text: 'We are looking for someone to help build our web product using React and TypeScript. Join a friendly team and ship features weekly.' });
    for (const f of ['salary_min', 'experience_min', 'location', 'education_requirements']) expect(body.draft.field_meta[f].status).toBe('not_found');
    expect(body.draft.salary_min).toBeNull();
    expect(body.draft.location).toBeNull();
  });
});

describe('JD extraction with AI (grounded)', () => {
  it('accepts grounded AI values, discards hallucinated facts, labels inferred classifications', async () => {
    const jd = 'Platform Engineer at Initech. You will build internal tooling with Python and Docker. We value curiosity and ownership. Location: Pune.';
    getAiProvider().enqueue({
      title: 'Platform Engineer',
      company_name: 'Initech',
      location: 'Pune',
      salary_min: 2000000, salary_max: 3000000, salary_currency: 'INR', // not in the JD → must be dropped
      experience_min: 3, // not in the JD → must be dropped
      seniority_level: 'mid',
      job_category: 'devops',
      required_skills: ['Python', 'Docker', 'Rust'], // Rust not in JD
      responsibilities: ['Build internal tooling with Python and Docker', 'Lead a team of 20 engineers'],
      key_requirements: ['Python and Docker experience'],
      hiring_contacts: [{ name: 'Jane Ghost', title: 'Recruiter', email: 'jane@initech.com' }],
      inferred_fields: ['seniority_level', 'job_category'],
      evidence: { salary_min: 'competitive pay' },
    });
    const { body } = await api.post('/api/jobs/extract').send({ text: jd });
    const d = body.draft;
    expect(d.company.name).toBe('Initech');
    expect(d.location).toBe('Pune');
    expect(d.salary_min).toBeNull();
    expect(d.experience_min).toBeNull();
    expect(d.required_skills).toEqual(['Python', 'Docker']);
    expect(d.responsibilities).toEqual(['Build internal tooling with Python and Docker']);
    expect(d.hiring_contacts).toEqual([]);
    expect(d.field_meta.seniority_level).toMatchObject({ status: 'inferred', source: 'ai' });
    expect(d.field_meta.company_name).toMatchObject({ status: 'explicit', source: 'ai' });
    expect(body.warnings.join(' ')).toMatch(/discarded/);
  });

  it('uses JSON-LD salary and education from a careers page', async () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'SDE II', description: '<p>Build services in Java and Spring Boot for our logistics platform. Work closely with product teams.</p>',
      hiringOrganization: { name: 'Globex' }, baseSalary: { currency: 'USD', value: { minValue: 140000, maxValue: 170000, unitText: 'YEAR' } },
      educationRequirements: { credentialCategory: 'bachelor degree' }, jobLocationType: 'TELECOMMUTE',
    })}</script>`;
    __setHttpTestDoubles({ fetch: async (u) => (u.endsWith('robots.txt') ? new Response('', { status: 404 }) : new Response(html, { headers: { 'content-type': 'text/html' } })) });
    getAiProvider().enqueue({ seniority_level: 'mid', inferred_fields: ['seniority_level'] });
    const { body } = await api.post('/api/jobs/extract').send({ url: 'https://globex.com/careers/sde2' });
    expect(body.draft).toMatchObject({ salary_min: 140000, salary_max: 170000, salary_currency: 'USD', salary_period: 'year', workplace_type: 'remote', education_requirements: ['bachelor degree'] });
    expect(body.draft.field_meta.salary_min).toMatchObject({ status: 'explicit', source: 'jsonld', confidence: 0.95 });
  });

  it('saves all extracted fields and keeps the original JD when the description is edited', async () => {
    getAiProvider().configured = false;
    const { body: ex } = await api.post('/api/jobs/extract').send({ text: STRUCTURED_JD });
    const { company, ...draft } = ex.draft;
    const res = await api.post('/api/jobs').send({ ...draft, title: draft.title, description: 'Edited summary', company: { name: 'Acme Payments' } });
    expect(res.status).toBe(201);
    expect(res.body.original_description).toBe(STRUCTURED_JD);
    expect(res.body.benefits).toHaveLength(2);
    expect(res.body.field_meta.salary_min.status).toBe('explicit');
    expect(res.body.salary_currency).toBe('INR');
  });
});

describe('rule helpers', () => {
  it('parses sections, salary formats, education, work mode and seniority', () => {
    expect(parseSections('Responsibilities:\n• Ship things\n\nPreferred qualifications\n- Rust').preferred).toEqual(['Rust']);
    expect(detectSalary('$120k - $150k per year')).toMatchObject({ min: 120000, max: 150000, currency: 'USD', period: 'year' });
    expect(detectSalary('no pay info')).toBeNull();
    expect(detectEducation('B.Tech in CS or equivalent experience')).toHaveLength(1);
    expect(detectWorkMode('This role is not remote; work from office in Pune')).toBe('onsite');
    expect(inferSeniority('Software Engineer II')).toBe('mid');
    expect(inferSeniority('SDE I')).toBe('entry');
    expect(inferSeniority('Engineering Manager')).toBe('manager');
  });
});
