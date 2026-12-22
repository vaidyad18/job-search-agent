import { evidenceAround, noPeopleExtractor, AI_CONTACT_CONSENT_MESSAGE, NO_AI_MESSAGE } from '../people.js';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const MAILBOX = /^(careers?|jobs?|recruit\w*|talent\w*|hr|hiring|people|apply|resumes?|cv|work|join\w*)$/i;

export default {
  type: 'job_posting',
  label: 'Job posting',
  async discover({ job, company, options = {} }) {
    const text = job.description || '';
    const candidates = [];
    const notes = [];
    if (!text.trim()) return { candidates, notes: ['No job description saved — nothing to scan. Other sources still search by company and role; add the JD later to include it.'] };
    const source = (needle, fields) => ({ type: 'job_posting', url: job.job_url, evidence: evidenceAround(text, needle), fields });

    const { people, aiUsed, dropped, error, consentMissing, unavailable } = await (options.extractPeople || noPeopleExtractor)(text, company.name);
    if (!aiUsed)
      notes.push(
        error ? `AI name extraction failed: ${error}` : unavailable ? `${NO_AI_MESSAGE}. Only named hiring contacts and email addresses were scanned.` : consentMissing ? `${AI_CONTACT_CONSENT_MESSAGE}. Only named hiring contacts and email addresses were scanned.` : 'AI not configured — only email addresses were scanned'
      );
    if (dropped) notes.push(`${dropped} AI-suggested name(s) were dropped because they don't appear verbatim in the posting`);

    for (const h of job.hiring_contacts || []) {
      if (h.name && !people.some((p) => p.full_name.toLowerCase() === h.name.toLowerCase()) && text.toLowerCase().includes(h.name.toLowerCase())) people.push({ full_name: h.name, designation: h.title || null, department: null });
    }
    const emails = [...new Set((text.match(EMAIL_RE) || []).map((e) => e.toLowerCase()))];
    const usedEmails = new Set();
    for (const p of people) {
      const parts = p.full_name.toLowerCase().split(/\s+/);
      const email = emails.find((e) => parts.some((t) => t.length > 2 && e.split('@')[0].includes(t)));
      if (email) usedEmails.add(email);
      // Trust is decided centrally (services/contacts/trust.js): the employer's posting is company-controlled, and an
      // email there is "verified" only if it is on the company's domain.
      candidates.push({ ...p, email: email || null, confidence: 0.9, source: source(p.full_name, ['full_name', p.designation && 'designation', email && 'email'].filter(Boolean)) });
    }
    for (const email of emails.filter((e) => !usedEmails.has(e))) {
      const local = email.split('@')[0];
      if (!MAILBOX.test(local)) {
        notes.push(`Found ${email} in the posting but couldn't attribute it to a named person — add it manually if you know who it belongs to`);
        continue;
      }
      candidates.push({
        full_name: `${company.name} hiring inbox`,
        designation: 'Recruiting team inbox (not an individual)',
        email,
        synthetic_name: true, // the name and title are labels this app wrote, not observed values
        confidence: 0.9,
        notes: 'Team mailbox published in the job posting.',
        source: source(email, ['email']),
      });
    }
    if (!candidates.length) notes.push('No named people or hiring emails in the job posting');
    return { candidates, notes };
  },
};
