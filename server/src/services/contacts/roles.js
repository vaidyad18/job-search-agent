/**
 * Role classification from a designation (deterministic, transparent).
 * role_level is fine-grained; role_category is the coarse enum stored on contacts (kept for compatibility).
 */
const RULES = [
  // Excluded by default (checked first so "CTO" never becomes an engineering manager)
  ['executive', /\b(ceo|cto|cfo|coo|cio|cpo|chief\b|co-?founder|founder|managing director|president|chairman|chairperson|owner|partner at)\b/],
  // A recruiter by title, even inside HR ("HR Recruiter", "Team Lead - Recruitment"): checked before HR and tech leads.
  ['recruiter', /\b(recruiter|recruitment|sourcer)\b/],
  ['hr', /\b(hr|human resources?|people (ops|operations|partner|team)|hrbp|hr business partner|payroll|employee experience)\b/],
  ['sales_marketing', /\b(sales|marketing|account executive|account manager|business development|bdr|sdr|growth|seo|brand|customer success|partnerships?)\b/],
  // Recruiting (allowed)
  ['recruiter', /\b(technical recruiter|tech recruiter|engineering recruiter|recruit(er|ing)|sourcer|sourcing)\b/],
  ['talent_acquisition', /\btalent (acquisition|partner)\b/],
  // Priority 1
  ['hiring_manager', /\bhiring manager\b/],
  ['engineering_director', /\b(director|vp|vice president|head)\b.*\b(engineering|technology|software|platform)\b|\b(engineering|technology) director\b/],
  ['engineering_manager', /\b(engineering|development|software|technology|tech|dev|platform|backend|frontend|mobile|qa|data) manager\b|\bmanager,? (engineering|software|development)\b|\bem\b/],
  ['tech_lead', /\b(tech(nical)? lead|team lead|engineering lead(er)?|lead (software |backend |frontend |full[- ]?stack |data |mobile |platform |devops )?(engineer|developer)|staff (software )?engineer|principal (software )?engineer|architect)\b/],
  // Priority 2
  ['senior_engineer', /\b(senior|sr\.?) (software |backend |frontend |full[- ]?stack |mobile |data |platform |devops |site reliability |ml |machine learning )?(engineer|developer|sde)\b|\b(sde|swe|software engineer)[- ]?(iii|3)\b/],
  ['engineer_ii', /\b(sde|swe|software (development )?engineer|engineer|developer)[- ]?(ii|2)\b|\bsoftware development engineer ii\b/],
  // Priority 3
  ['engineer_i', /\b(sde|swe|software (development )?engineer|engineer|developer)[- ]?(i|1)\b|\b(associate|junior|jr\.?|graduate|trainee) (software )?(engineer|developer)\b|\bsde-?1\b/],
  ['engineer', /\b(engineer|developer|sde|swe|programmer|scientist)\b/],
];

export const ROLE_LEVELS = {
  engineering_manager: { priority: 1, label: 'Engineering manager', category: 'engineering_manager' },
  hiring_manager: { priority: 1, label: 'Hiring manager', category: 'hiring_manager' },
  tech_lead: { priority: 1, label: 'Tech lead', category: 'tech_lead' },
  engineering_director: { priority: 2, label: 'Engineering director', category: 'engineering_manager' },
  senior_engineer: { priority: 2, label: 'Senior engineer', category: 'senior_engineer' },
  engineer_ii: { priority: 2, label: 'SDE II / Engineer II', category: 'engineer' },
  engineer: { priority: 2, label: 'Engineer', category: 'engineer' },
  recruiter: { priority: 2, label: 'Recruiter', category: 'recruiter' },
  engineer_i: { priority: 3, label: 'SDE I / Engineer I', category: 'engineer' },
  talent_acquisition: { priority: 3, label: 'Talent acquisition', category: 'talent_acquisition' },
  other: { priority: 4, label: 'Other', category: 'other' },
  executive: { priority: 9, label: 'Executive', category: 'other', excluded: true },
  hr: { priority: 9, label: 'HR', category: 'other', excluded: true },
  sales_marketing: { priority: 9, label: 'Sales / marketing', category: 'other', excluded: true },
};

export function classifyLevel(designation) {
  const d = ` ${String(designation || '').toLowerCase()} `;
  if (!d.trim()) return 'other';
  for (const [level, re] of RULES) if (re.test(d)) return level;
  return 'other';
}

export const isExcludedLevel = (level) => !!ROLE_LEVELS[level]?.excluded;
export const levelPriority = (level) => ROLE_LEVELS[level]?.priority ?? 4;

/** Coarse role_category (existing enum). */
export function classifyRole(designation) {
  return ROLE_LEVELS[classifyLevel(designation)].category;
}

export const ROLE_REASON = {
  engineering_manager: 'Engineering manager — likely owns or influences hiring for the team',
  hiring_manager: 'Hiring manager — decides on candidates for the role',
  tech_lead: 'Technical lead — usually interviews candidates and can refer',
  engineering_director: 'Engineering leadership — can route you to the right team',
  senior_engineer: 'Senior engineer — can share team context and refer',
  engineer_ii: 'Engineer (SDE II level) — peer on the team, can refer',
  engineer: 'Engineer at the company — can share context and may refer',
  recruiter: 'Recruiter — screens candidates and can route your application',
  engineer_i: 'Engineer (SDE I level) — can share context and may refer',
  talent_acquisition: 'Talent acquisition — involved in hiring pipelines',
  other: 'Works at the company; role relevance unclear',
  executive: 'Executive — excluded by default (rarely the right first contact)',
  hr: 'HR — excluded by default',
  sales_marketing: 'Sales / marketing — excluded by default',
};

/** Source-based confidence that the person and their details are accurate and current. */
export const SOURCE_CONFIDENCE = { manual: 1, job_posting: 0.9, team_page: 0.8, company_website: 0.8, blog: 0.7, github: 0.6, search_api: 0.6 };
