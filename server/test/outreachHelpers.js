import { api } from './helpers.js';

/** Seed a profile, job and approved contact; enable AI consent. */
export async function seedOutreach({ email = 'priya@acme.com' } = {}) {
  await api.patch('/api/settings').send({ ai_data_consent: true });
  await api.patch('/api/profile/basics').send({ full_name: 'Jane Doe' });
  await api.post('/api/profile/skills').send({ name: 'Node.js' });
  await api.post('/api/profile/skills').send({ name: 'PostgreSQL' });
  await api.post('/api/profile/experiences').send({ type: 'internship', company: 'Globex', title: 'Backend Intern', bullets: ['Built REST APIs serving 10k daily users'], technologies: ['Node.js'] });
  const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: 'Build APIs with Node.js, PostgreSQL and Kubernetes.', required_skills: ['Node.js', 'PostgreSQL', 'Kubernetes'], company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/9' });
  const { body: contact } = await api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, full_name: 'Priya Sharma', designation: 'Technical Recruiter', email });
  return { job, contact };
}

export const goodDraft = {
  subject: 'Backend Engineer role at Acme',
  body: 'Hi Priya,\n\nI saw the Backend Engineer opening at Acme. During my internship at Globex I built REST APIs serving 10k daily users with Node.js, and I work with PostgreSQL regularly.\n\nWould you be open to a short chat about the role?\n\nThanks,\nJane',
  claims: [
    { text: 'Internship at Globex building REST APIs', source: 'profile', ref: 'P3' },
    { text: 'Backend Engineer role at Acme', source: 'job', ref: 'J2' },
  ],
};
