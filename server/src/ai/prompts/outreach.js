import { aiInputLimit } from '../index.js';
import { z } from 'zod';

export const OUTREACH_PROMPT_VERSION = 'outreach-v1';

export const MESSAGE_SPECS = {
  cold_email: { channels: ['email'], intent: 'a short cold email expressing interest in the role and asking for a brief conversation or for the right person to talk to', words: [90, 160] },
  referral_request: { channels: ['email', 'linkedin'], intent: 'a polite referral request: explain fit briefly and ask whether they would be comfortable referring you, making it easy to say no', words: [80, 150] },
  recruiter_outreach: { channels: ['email', 'linkedin'], intent: 'a message to a recruiter: state the role, the 2-3 strongest matching qualifications, and ask about next steps', words: [80, 150] },
  hiring_manager: { channels: ['email', 'linkedin'], intent: "a message to the hiring/engineering manager: connect your most relevant work to the team's needs from the job description; ask for a short chat", words: [90, 160] },
  linkedin_connection: { channels: ['linkedin'], intent: 'a LinkedIn connection request note', maxChars: 300 },
  linkedin_followup: { channels: ['linkedin'], intent: 'a LinkedIn message after they accepted the connection: thank them and make one concrete ask about the role', words: [50, 110] },
  followup: { channels: ['email', 'linkedin'], intent: 'a brief, polite follow-up to a previous message that got no reply; add one new relevant point; no guilt-tripping', words: [40, 90] },
};

export const TONES = ['professional', 'friendly', 'concise', 'enthusiastic'];

export const outreachOutput = z.object({
  subject: z.string().nullish().transform((v) => (v ? v.trim() : null)),
  body: z.string().min(20),
  claims: z
    .array(z.object({ text: z.string(), source: z.enum(['profile', 'job', 'contact', 'none']).catch('none'), ref: z.string().nullish() }))
    .nullish()
    .transform((v) => v || []),
});

export const OUTREACH_SYSTEM = `You write job-search outreach messages for a candidate. They will be reviewed and sent by the candidate.
STRICT RULES:
1. Use ONLY facts in the FACTS section. Never invent experience, skills, numbers, projects, employers, degrees, achievements or opinions.
2. Never invent a relationship or prior interaction (no "we met", "as discussed", "I loved your post", "mutual friend").
3. Facts about the recipient are limited to the RECIPIENT facts. Do not guess what they work on.
4. Sound like a real person: plain words, specific, short sentences. Do NOT use: "I hope this email finds you well", "I am writing to express", "passionate", "thrilled", "leverage", "synergy", "delve", "esteemed", "I am confident that", "game-changer", "cutting-edge", em dashes.
5. Respect the length limit. No placeholders like [Name]. Sign off with the candidate's first name only.
6. List every factual statement you made in "claims", each with the fact id (e.g. "P3", "J2", "C1") it comes from.
Reply with JSON only: {"subject": string|null, "body": string, "claims": [{"text": string, "source": "profile"|"job"|"contact", "ref": string}]}`;

/** A job counts as having a JD only when real posting text was saved (company + title alone is not a JD). */
export const hasJobDescription = (job) => String(job?.description || '').trim().length >= 50;

/** Build numbered fact lists so every claim can be traced to an id. */
export function buildFacts({ profile, job, contact }) {
  const P = [];
  const b = profile.basics;
  if (b.full_name) P.push(`Name: ${b.full_name}`);
  if (b.headline) P.push(`Headline: ${b.headline}`);
  if (b.summary) P.push(`Summary: ${b.summary}`);
  if (b.experience_level) P.push(`Experience level: ${b.experience_level}`);
  if (b.years_of_experience != null) P.push(`Years of experience: ${b.years_of_experience}`);
  if (profile.skills.length) P.push(`Skills: ${profile.skills.map((s) => s.name).join(', ')}`);
  for (const e of profile.experiences) {
    P.push(`${e.type === 'internship' ? 'Internship' : 'Role'}: ${e.title} at ${e.company}${e.start_date ? ` (${e.start_date} – ${e.end_date || 'present'})` : ''}${e.technologies.length ? `; tech: ${e.technologies.join(', ')}` : ''}`);
    for (const bl of e.bullets) P.push(`  At ${e.company}: ${bl}`);
  }
  for (const p of profile.projects) {
    P.push(`Project: ${p.name}${p.description ? ` — ${p.description}` : ''}${p.technologies.length ? `; tech: ${p.technologies.join(', ')}` : ''}`);
    for (const bl of p.bullets) P.push(`  Project ${p.name}: ${bl}`);
  }
  for (const e of profile.education) P.push(`Education: ${[e.degree, e.field].filter(Boolean).join(' in ')}${e.degree || e.field ? ', ' : ''}${e.institution}${e.end_date ? ` (${e.end_date})` : ''}${e.grade ? `, ${e.grade}` : ''}`);
  for (const a of profile.achievements) P.push(`Achievement: ${a.title}${a.description ? ` — ${a.description}` : ''}`);

  const J = [`Company: ${job.company_name}`, `Role: ${job.title}`];
  if (job.department) J.push(`Team/department: ${job.department}`);
  if (job.location) J.push(`Location: ${job.location}`);
  if (job.required_skills.length) J.push(`Required skills: ${job.required_skills.join(', ')}`);
  if (job.nice_to_have_skills.length) J.push(`Nice-to-have skills: ${job.nice_to_have_skills.join(', ')}`);
  if (job.experience_text) J.push(`Experience asked: ${job.experience_text}`);
  if (job.job_url) J.push(`Job posting URL: ${job.job_url}`);
  if (job.description) J.push(`Description excerpt: ${job.description.slice(0, aiInputLimit(2500))}`);

  const C = [`Name: ${contact.full_name}`, `Works at: ${job.company_name}`];
  if (contact.designation) C.push(`Title: ${contact.designation}`);
  if (contact.department) C.push(`Department: ${contact.department}`);

  const fmt = (prefix, list) => list.map((f, i) => `${prefix}${i + 1}. ${f}`).join('\n');
  const jdAvailable = hasJobDescription(job);
  const jobHeader = jdAvailable ? 'JOB (J) — from the saved job posting' : 'JOB (J) — only the company, role and link are known; there is NO job description';
  return { P, J, C, jdAvailable, text: `CANDIDATE (P) — from the candidate's own profile:\n${fmt('P', P)}\n\n${jobHeader}:\n${fmt('J', J)}\n\nRECIPIENT (C):\n${fmt('C', C)}` };
}

/** Extra rules when only company + role are known: a generic but personal request, no claimed fit with unknown requirements. */
export const NO_JD_RULES = `
NO JOB DESCRIPTION IS AVAILABLE for this role. Write a generic but personal request: name the role and company, give the candidate's 2-3 strongest profile facts for this kind of role, and ask your question.
Do NOT claim or imply knowledge of the role's requirements, responsibilities, team, tech stack or projects (no "your requirements", "the job description", "what you're looking for", "matches the role's needs"). Do not say the candidate is a perfect or strong match for specific requirements.`;

export function buildOutreachPrompt({ facts, channel, messageType, tone, instructions, previous, maxChars }) {
  const spec = MESSAGE_SPECS[messageType];
  const max = maxChars || spec.maxChars;
  const limit = max ? `at most ${max} characters in total (hard limit)` : `${spec.words[0]}-${spec.words[1]} words`;
  return `FACTS
${facts.text}

TASK
Write ${spec.intent}.
Channel: ${channel === 'email' ? 'email (include a specific subject line, under 9 words)' : 'LinkedIn (subject must be null)'}.
Tone: ${tone}. Length: ${limit}.
Address the recipient by first name. Mention the specific role. Pick the 2-3 candidate facts most relevant to the job — do not list everything.
${facts.jdAvailable === false ? NO_JD_RULES : ''}${previous ? `\nThis replaces an earlier draft; write a meaningfully different version.\nEarlier draft:\n"""${previous.slice(0, 1500)}"""` : ''}
${instructions ? `\nExtra instructions from the candidate (follow them unless they conflict with the STRICT RULES): ${instructions.slice(0, 500)}` : ''}`;
}
