/** Classify a designation into a role category (rule-based, transparent). */
export function classifyRole(designation) {
  const d = String(designation || '').toLowerCase();
  if (!d) return 'other';
  if (/recruit|sourcer|sourcing/.test(d)) return 'recruiter';
  if (/talent|people partner|\bhr\b|human resources|people operations|hrbp/.test(d)) return 'talent_acquisition';
  if (/hiring manager/.test(d)) return 'hiring_manager';
  if (/(engineering|development|software|technology|tech) manager|manager,? (engineering|software)|head of (engineering|technology|platform|backend|frontend)|director.*(engineering|technology)|vp.*engineering|\bcto\b|chief technology/.test(d))
    return 'engineering_manager';
  if (/tech(nical)? lead|team lead|lead (software |backend |frontend )?(engineer|developer)|staff|principal|architect/.test(d)) return 'tech_lead';
  if (/(senior|sr\.?) .*(engineer|developer|sde)|sde[- ]?(ii|iii|2|3)/.test(d)) return 'senior_engineer';
  if (/engineer|developer|\bsde\b|programmer|scientist/.test(d)) return 'engineer';
  return 'other';
}

/** Base relevance for outreach on a job application. */
export const ROLE_WEIGHT = {
  recruiter: 0.9,
  talent_acquisition: 0.8,
  hiring_manager: 0.9,
  engineering_manager: 0.85,
  tech_lead: 0.7,
  senior_engineer: 0.6,
  engineer: 0.5,
  other: 0.2,
};

export const ROLE_REASON = {
  recruiter: 'Recruiter — usually screens candidates and can route your application',
  talent_acquisition: 'Talent acquisition / HR — involved in hiring pipelines',
  hiring_manager: 'Hiring manager — decides on candidates for the role',
  engineering_manager: 'Engineering leader — likely owns or influences hiring for engineering roles',
  tech_lead: 'Technical lead — often interviews candidates and can refer',
  senior_engineer: 'Senior engineer — can share team context and may refer',
  engineer: 'Engineer at the company — can share context and may refer',
  other: 'Works at the company; role relevance unclear',
};

/** Source-based confidence that the person/details are accurate. */
export const SOURCE_CONFIDENCE = { manual: 1, job_posting: 0.9, team_page: 0.75, company_website: 0.75, blog: 0.65, github: 0.6, search_api: 0.5 };
