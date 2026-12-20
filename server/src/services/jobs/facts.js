/** Deterministic fact extraction from JD text. Explicit facts only; inferences are labelled by callers. */
const CUR = { '$': 'USD', '₹': 'INR', '€': 'EUR', '£': 'GBP', usd: 'USD', inr: 'INR', eur: 'EUR', gbp: 'GBP', cad: 'CAD', aud: 'AUD', sgd: 'SGD', rs: 'INR', 'rs.': 'INR' };
const MULT = { k: 1e3, l: 1e5, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, lpa: 1e5, m: 1e6, million: 1e6, cr: 1e7, crore: 1e7 };
const CURRENCY = String.raw`(\$|₹|€|£|USD|INR|EUR|GBP|CAD|AUD|SGD|Rs\.?)`;
const AMOUNT = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(k|K|L|LPA|lpa|lakhs?|lacs?|M|million|Cr|crore)?`;
const SALARY_RE = new RegExp(`${CURRENCY}\\s?${AMOUNT}\\s*(?:-|–|—|to)\\s*${CURRENCY}?\\s?${AMOUNT}(?:\\s*(?:per|/|a|an)\\s*(year|yr|annum|month|mo|hour|hr))?`, 'i');
const LPA_RE = /(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*(LPA|lakhs? per annum)/i;

const num = (s, unit) => {
  const n = Number(String(s).replace(/,/g, ''));
  return Math.round(n * (unit ? MULT[unit.toLowerCase()] || 1 : 1));
};

export function detectSalary(text) {
  const m = text.match(SALARY_RE);
  if (m) {
    const [, c1, a1, u1, c2, a2, u2, per] = m;
    const unit2 = u2 || u1;
    const currency = CUR[(c1 || c2).toLowerCase()] || (c1 || c2).toUpperCase();
    let period = per ? (/^(year|yr|annum)$/i.test(per) ? 'year' : /^mo/i.test(per) ? 'month' : 'hour') : null;
    if (/lpa/i.test(`${u1} ${u2}`)) period = 'year';
    return { min: num(a1, u1 || (unit2 && !/lpa/i.test(unit2) ? unit2 : u1 || unit2)), max: num(a2, unit2), currency, period, text: m[0].trim() };
  }
  const l = text.match(LPA_RE);
  if (l) return { min: num(l[1], 'l'), max: num(l[2], 'l'), currency: 'INR', period: 'year', text: l[0] };
  return null;
}

export function detectEducation(text) {
  const out = [];
  for (const line of text.split(/\n|(?<=[.;])\s+/)) {
    const s = line.replace(/^\s*(?:[-*•●▪◦·]|\d+[.)])\s*/, '').trim();
    if (s.length > 8 && s.length < 250 && /\b(bachelor'?s?|master'?s?|b\.?\s?tech|m\.?\s?tech|b\.?e\.?\b|b\.?sc|m\.?sc|ph\.?d|degree in|graduate degree|diploma|mca|bca)\b/i.test(s) && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 5);
}

export function detectWorkMode(text) {
  const t = text.toLowerCase();
  if (/\bhybrid\b/.test(t)) return 'hybrid';
  if (/\b(fully |100% )?remote\b/.test(t) && !/\b(not|no) remote\b|remote work is not/.test(t)) return 'remote';
  if (/\b(on-?site|in[- ]office|work from office|wfo)\b/.test(t)) return 'onsite';
  return null;
}

const INTERNSHIP_RE = new RegExp(
  [
    String.raw`\b(?:this|the) (?:role|position|opportunity|job|program|programme) is an? (?:[\w-]+ ){0,3}internship\b`,
    String.raw`\b(?:paid|unpaid|summer|winter|spring|fall|autumn|full[- ]time|part[- ]time|remote|virtual|\d+[- ]?(?:week|month)s?|(?:three|six|twelve)[- ]months?)\s+internship\b`,
    String.raw`\binternship (?:program|programme|position|role|opportunity|duration|period|stipend|offer)\b`,
    String.raw`\bintern(?:ship)? (?:role|position)\b`,
    String.raw`\b(?:hiring|seeking|looking for) (?:an? )?(?:[\w-]+ ){0,2}interns?\b`,
    String.raw`\b(?:as an|join us as an|join as an) (?:[\w-]+ ){0,2}intern\b`,
    String.raw`\bstipend\b`,
    String.raw`\bemployment type\s*[:\-–]\s*intern`,
  ].join('|')
);

export function detectEmploymentType(text) {
  const t = text.toLowerCase();
  // Only when the text describes this position as an internship: "A job, internship or project counts" (experience
  // the candidate may have) or "Former interns" must not turn a full-time role into one.
  if (INTERNSHIP_RE.test(t)) return 'internship';
  if (/\bfull[- ]time\b/.test(t)) return 'full_time';
  if (/\bpart[- ]time\b/.test(t)) return 'part_time';
  if (/\b(contract|contractor|freelance)\b/.test(t)) return 'contract';
  if (/\btemporary\b/.test(t)) return 'temporary';
  return null;
}

export function detectLocation(text) {
  const m = text.match(/\b(?:location|based in|office location|work location)s?\s*[:\-–]\s*([^\n|]{2,80})/i);
  if (m) return m[1].trim().replace(/[.;]$/, '');
  // "… in Bengaluru (Hybrid)" / "… in Berlin, Germany (Remote)"
  const w = text.match(/\bin ([A-Z][A-Za-z.\- ]{1,30}(?:, [A-Z][A-Za-z.\- ]{1,30})?) \((?:hybrid|remote|on-?site|in[- ]office)\)/i);
  return w ? w[1].trim() : null;
}

/** "Acme Payments is hiring …" / "Join Acme as …" / "About Acme:" */
export function detectCompany(text) {
  const m = text.match(/(?:^|\n)\s*([A-Z][A-Za-z0-9&.'\- ]{1,40}?) (?:is|are) (?:hiring|looking for|seeking)\b/) || text.match(/\bAbout ([A-Z][A-Za-z0-9&.'\- ]{1,40}?)\s*[:\n]/) || text.match(/\bJoin ([A-Z][A-Za-z0-9&.'\-]{1,30}(?: [A-Z][A-Za-z0-9&.'\-]{1,30})?) (?:as|and)\b/);
  const c = m?.[1]?.trim();
  return c && !/^(we|you|our team|the team|us|the role|this role)$/i.test(c) ? c : null;
}

/** Inferred from the title (and experience if the title is silent). */
export function inferSeniority(title, expMin) {
  const t = String(title || '').toLowerCase();
  if (/\bintern(ship)?\b/.test(t)) return 'intern';
  if (/\bdirector\b|\bhead of\b|\bvp\b/.test(t)) return 'director';
  if (/\bmanager\b/.test(t)) return 'manager';
  if (/\bprincipal\b/.test(t)) return 'principal';
  if (/\bstaff\b/.test(t)) return 'staff';
  if (/\b(lead|tech lead|team lead)\b/.test(t)) return 'lead';
  if (/\b(senior|sr\.?)\b|\b(sde|swe|engineer)\s*(iii|3)\b/.test(t)) return 'senior';
  if (/\b(junior|jr\.?|entry|graduate|fresher|associate)\b|\b(sde|swe|engineer)\s*(i|1)\b/.test(t)) return 'entry';
  if (/\b(sde|swe|engineer|developer)\s*(ii|2)\b|\bmid\b/.test(t)) return 'mid';
  if (expMin == null) return null;
  return expMin < 2 ? 'entry' : expMin < 5 ? 'mid' : 'senior';
}

const CATEGORIES = [
  ['machine_learning', /\b(machine learning|ml engineer|ai engineer|deep learning|llm|nlp)\b/i],
  ['data', /\b(data engineer|data scientist|analytics|data platform|etl)\b/i],
  ['devops', /\b(devops|sre|site reliability|platform engineer|infrastructure|cloud engineer)\b/i],
  ['mobile', /\b(android|ios|mobile|react native|flutter)\b/i],
  ['full_stack', /\b(full[- ]?stack)\b/i],
  ['frontend', /\b(front[- ]?end|ui engineer|react developer|web developer)\b/i],
  ['backend', /\b(back[- ]?end|server[- ]side|api)\b/i],
  ['qa', /\b(qa|quality assurance|test automation|sdet)\b/i],
  ['security', /\b(security engineer|appsec|infosec)\b/i],
];
export function inferJobCategory(title, skills = []) {
  for (const [cat, re] of CATEGORIES) if (re.test(title || '')) return cat;
  const s = skills.join(' ');
  if (/React|Vue|Angular|CSS/.test(s) && /Node\.js|Django|Spring|Go|Java|Python/.test(s)) return 'full_stack';
  if (/React|Vue|Angular|CSS/.test(s)) return 'frontend';
  if (/Node\.js|Django|Spring|Go|Java|PostgreSQL|MySQL/.test(s)) return 'backend';
  return title ? 'software_engineering' : null;
}

/** Find an "apply" link in HTML or a URL in text. */
export function detectApplyUrl(text) {
  const m = String(text).match(/https?:\/\/[^\s)>"']*(apply|application|careers|jobs)[^\s)>"']*/i);
  return m ? m[0] : null;
}
