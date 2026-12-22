import { detectSkills } from '../jobs/keywords.js';

/**
 * Claim guardrail. Deterministic checks that run on every version (AI-generated or user-edited):
 *  - numbers/percentages must appear in the candidate profile or job facts
 *  - technologies mentioned must be in the candidate profile (else flagged so you don't claim them)
 *  - capitalised names (companies, people, schools, products) must appear in some fact
 *  - phrases implying a prior relationship are always flagged
 *  - when no job description is saved, phrases claiming knowledge of the posting's requirements are flagged
 * The AI's own claim list is also checked: claims citing a non-existent fact id are flagged.
 * Returns [{ claim_text, status: 'supported'|'unsupported', evidence_source, evidence_ref }].
 */
const RELATIONSHIP = [
  /\bwe (?:met|spoke|talked|chatted)\b/i,
  /\bas (?:we )?discussed\b/i,
  /\bour (?:last |recent )?(?:conversation|chat|call|meeting)\b/i,
  /\bmutual (?:friend|connection)s?\b/i,
  /\byou (?:mentioned|told me|said)\b/i,
  /\b(?:loved|enjoyed|read|saw) your (?:recent )?(?:post|talk|article|blog|presentation|tweet)\b/i,
  /\breferred (?:me|by)\b/i,
  /\bfollowing up on our\b/i,
];

/** Phrases that claim knowledge of the posting's content — unsupported when no job description is saved. */
const JD_REFERENCES = [
  /\b(?:the|this|your) job (?:description|posting|ad|listing)\b/i,
  /\b(?:the|this|your) (?:role|position|team)(?:'s)? (?:requires?|requirements?|needs|calls for|asks for)\b/i,
  /\byour (?:requirements?|needs|tech stack|stack)\b/i,
  /\b(?:what|who) you(?:'re| are) looking for\b/i,
  /\b(?:requirements?|responsibilities|qualifications) (?:listed|mentioned|in the (?:posting|description|jd))\b/i,
  /\b(?:match(?:es)?|aligns? with|fits?) (?:the|your|all) (?:requirements?|qualifications|criteria)\b/i,
  /\bperfect (?:match|fit)\b/i,
];

const STOP = new Set(
  'i hi hello dear thanks thank best regards cheers sincerely warm warmly kind the a an and or but if so it its this that these those my our your their we you he she they is are was were be been am would could should will can may might do does did have has had not no yes also just please let me looking role team company job position opportunity engineer engineering software developer manager recruiter linkedin email today monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december'.split(
    ' '
  )
);

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9+#.%\s]/g, ' ').replace(/\s+/g, ' ');

export function checkClaims({ subject, body, facts, aiClaims = [], skillsInProfile = [], contextNames = [] }) {
  const text = `${subject || ''}\n${body}`;
  const profileText = norm(facts.P.join(' \n '));
  const jobText = norm(facts.J.join(' \n '));
  const contactText = norm(facts.C.join(' \n '));
  const allText = `${profileText} ${jobText} ${contactText} ${norm(contextNames.join(' '))}`;
  const numText = (list) => list.join(' ').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const profileNums = numText(facts.P);
  const jobNums = numText(facts.J);
  const results = [];
  const seen = new Set();
  const add = (r) => {
    const k = `${r.status}|${r.claim_text.toLowerCase()}`;
    if (!seen.has(k)) {
      seen.add(k);
      results.push(r);
    }
  };

  // 1. Relationship fabrication
  for (const re of RELATIONSHIP) {
    const m = text.match(re);
    if (m) add({ claim_text: `Implies a prior interaction: "${m[0]}"`, status: 'unsupported', evidence_source: 'none', evidence_ref: null });
  }

  // 1b. Without a saved job description, the message can't claim to know the posting's content.
  if (facts.jdAvailable === false) {
    for (const re of JD_REFERENCES) {
      const m = text.match(re);
      if (m) add({ claim_text: `Refers to the job's requirements ("${m[0]}"), but no job description is saved for this job — add the JD or remove this`, status: 'unsupported', evidence_source: 'none', evidence_ref: null });
    }
  }

  // 2. Numbers (ignore years like 2024 only if present in facts; ignore small ordinal/day numbers in "5 minutes"/"15 mins")
  for (const m of text.matchAll(/\b\d[\d,.]*\s*(?:%|\+|k\b|x\b|million|lakh|users|requests|ms|hours?|years?|months?)?/gi)) {
    const raw = m[0].trim();
    const digits = raw.match(/\d[\d,.]*/)[0].replace(/[.,]$/, '').replace(/,(?=\d{3}\b)/g, '');
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 12).toLowerCase();
    if (/^\s*(?:-|–)?\s*min/.test(after) || /^(?:minutes?|mins?)/.test(raw.replace(/[\d\s]/g, ''))) continue; // "a 15-minute chat"
    if (Number(digits) <= 3 && !/%|years?|users/i.test(raw)) continue; // "2-3 things", small counts
    const numRe = new RegExp(`(^|[^\\d.])${digits.replace('.', '\\.')}(?![\\d])`);
    if (numRe.test(profileNums) || numRe.test(jobNums)) {
      add({ claim_text: `Number "${raw}"`, status: 'supported', evidence_source: numRe.test(profileNums) ? 'profile' : 'job', evidence_ref: null });
    } else {
      add({ claim_text: `Number "${raw}" doesn't appear in your profile or the job`, status: 'unsupported', evidence_source: 'none', evidence_ref: null });
    }
  }

  // 3. Technologies must be in the candidate profile
  const profileSkills = new Set(skillsInProfile.map((s) => s.toLowerCase()));
  const detected = detectSkills(text);
  const detectedLower = new Set(detected.map((s) => s.toLowerCase()));
  for (const skill of detected) {
    const inProfile = profileSkills.has(skill.toLowerCase()) || profileText.includes(skill.toLowerCase());
    if (inProfile) add({ claim_text: `Mentions ${skill}`, status: 'supported', evidence_source: 'profile', evidence_ref: null });
    else
      add({
        claim_text: `Mentions ${skill}, which isn't in your profile${jobText.includes(skill.toLowerCase()) ? ' (it is in the job)' : ''} — make sure the message doesn't claim experience with it`,
        status: 'unsupported',
        evidence_source: jobText.includes(skill.toLowerCase()) ? 'job' : 'none',
        evidence_ref: null,
      });
  }

  // 4. Capitalised names not found anywhere in the facts
  const sentences = text.split(/(?<=[.!?\n])\s+/);
  for (const sentence of sentences) {
    const words = [...sentence.matchAll(/\b[A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*)*/g)];
    for (const w of words) {
      if (w.index === 0 && !w[0].includes(' ')) continue; // sentence-initial single word
      const phrase = w[0].replace(/[.']+$/, '').replace(/^(?:Hi|Hello|Dear|Thanks|Best|Regards|Cheers|I)\s+/, '');
      const tokens = phrase.split(/\s+/).filter((t) => !STOP.has(t.toLowerCase()) && !detectedLower.has(t.toLowerCase())); // technologies are checked above
      if (!tokens.length) continue;
      const missing = tokens.filter((t) => t.length > 1 && !allText.includes(norm(t).trim()));
      if (missing.length) add({ claim_text: `Name "${phrase}" isn't in your profile, the job or the recipient's details`, status: 'unsupported', evidence_source: 'none', evidence_ref: null });
    }
  }

  // 5. AI-declared claims: verify the cited fact id exists
  const lists = { profile: facts.P, job: facts.J, contact: facts.C };
  const prefix = { profile: 'P', job: 'J', contact: 'C' };
  for (const c of aiClaims) {
    const list = lists[c.source];
    const idx = c.ref && list ? Number(String(c.ref).replace(new RegExp(`^${prefix[c.source]}`, 'i'), '')) : NaN;
    if (list && idx >= 1 && idx <= list.length) add({ claim_text: c.text, status: 'supported', evidence_source: c.source, evidence_ref: `${prefix[c.source]}${idx}: ${list[idx - 1].slice(0, 300)}` });
    else add({ claim_text: `${c.text} (no matching fact)`, status: 'unsupported', evidence_source: 'none', evidence_ref: null });
  }
  return results;
}

const BANNED = ['hope this email finds you well', 'i am writing to express', 'passionate', 'thrilled', 'leverage', 'synergy', 'delve', 'esteemed', 'i am confident that', 'game-changer', 'cutting-edge', '—', '[name]', '[company]'];

/** Non-blocking style warnings. */
export function lintMessage({ channel, messageType, subject, body, maxChars, words }) {
  const warnings = [];
  const lower = `${subject || ''} ${body}`.toLowerCase();
  for (const p of BANNED) if (lower.includes(p)) warnings.push(p === '—' ? 'Contains an em dash (reads as AI-written)' : `Contains "${p}"`);
  if (channel === 'email' && !subject?.trim()) warnings.push('Email has no subject');
  if (maxChars && body.length > maxChars) warnings.push(`${body.length} characters — LinkedIn connection notes allow ${maxChars}`);
  const wc = body.trim().split(/\s+/).length;
  if (words && wc > words[1] * 1.3) warnings.push(`${wc} words — aim for under ${words[1]}`);
  if (messageType === 'linkedin_connection' && maxChars && body.length > maxChars) warnings.push('Shorten before sending — LinkedIn will truncate it');
  return warnings;
}
