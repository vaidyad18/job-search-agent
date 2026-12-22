import crypto from 'node:crypto';
import { statedWorkMode, containsPhrase, locationMatches } from '../../matching/scorer.js';
import { classifyLevel } from '../../contacts/roles.js';

/**
 * Deterministic targeting suggestions for one job (M7.4): teams, departments, target roles, locations, work mode,
 * seniority and a location mode. Rules only: no AI, no network. Same job → same suggestions.
 *
 * Every suggestion carries its evidence: { text, source, explicit }.
 *   text      the exact supporting text (a sentence of the description, or the value of a structured job field);
 *   source    where it came from: job_description | job_title | job_location | job_department | job_workplace_type |
 *             job_seniority | job_category | default;
 *   explicit  true when the job states it ("join our Payments Platform team"), false when it is inferred from other
 *             details (a department guessed from the job category, the default roles to look for).
 *
 * Nothing is invented: a team or department is suggested only when a phrase in the job names it. When nothing is
 * stated, the list stays empty and a note says so. Ambiguities (several teams, conflicting work modes) are noted.
 *
 * Limitations (documented): English phrasing only; teams must be named next to a team word (team, squad, group, pod,
 * tribe, org, department, division) or on a "Team:"/"Department:" line; locations must be capitalised place names in
 * a recognised phrase; anything phrased differently is missed rather than guessed.
 */
export const EXTRACTOR_VERSION = 1;
export const LOCATION_MODES = ['filter', 'signal', 'any'];
export const MAX_SUGGESTED = { teams: 5, departments: 3, roles: 5, locations: 6 };

// The job's engineering area → the peer roles worth searching for (shared with the LinkedIn source's original queries).
export const CATEGORY_ROLE = {
  backend: ['Backend Engineer', 'Senior Backend Engineer'],
  frontend: ['Frontend Engineer', 'Senior Frontend Engineer'],
  full_stack: ['Full Stack Engineer', 'Senior Full Stack Engineer'],
  mobile: ['Mobile Engineer'],
  data: ['Data Engineer'],
  machine_learning: ['Machine Learning Engineer'],
  devops: ['Site Reliability Engineer', 'DevOps Engineer'],
  qa: ['SDET'],
};
const CATEGORY_DEPARTMENT = { backend: 'Engineering', frontend: 'Engineering', full_stack: 'Engineering', mobile: 'Engineering', devops: 'Engineering', qa: 'Engineering', data: 'Data', machine_learning: 'Machine Learning' };
const TITLE_DEPARTMENT = [
  [/\bdata\b/i, 'Data'],
  [/\b(machine learning|ml|ai)\b/i, 'Machine Learning'],
  [/\bsecurity\b/i, 'Security'],
  [/\binfrastructure\b/i, 'Infrastructure'],
  [/\bplatform\b/i, 'Platform'],
  [/\b(engineer|developer|sde|swe|programmer)\b/i, 'Engineering'],
];

// Words that name a whole function rather than a team ("join our engineering team" → department Engineering).
const DEPARTMENT_WORDS = new Set(['engineering', 'software engineering', 'technology', 'tech', 'product', 'product engineering', 'design', 'data', 'security', 'infrastructure', 'research', 'r&d', 'it', 'sales', 'marketing', 'finance', 'operations', 'legal', 'people', 'hr', 'human resources', 'customer success', 'support', 'engineering and product', 'product and engineering']);
// Leading words that describe a team rather than name it ("our talented, fast-growing Payments team" → "Payments").
const FILLER = new Set(['our', 'the', 'a', 'an', 'its', 'their', 'your', 'this', 'that', 'great', 'amazing', 'awesome', 'talented', 'growing', 'fast-growing', 'rapidly', 'world-class', 'dynamic', 'small', 'passionate', 'diverse', 'global', 'high-performing', 'distributed', 'collaborative', 'friendly', 'entire', 'whole', 'wider', 'broader', 'same', 'new', 'best', 'strong', 'brilliant', 'incredible', 'exceptional', 'expanding', 'remote', 'core', 'cross-functional', 'agile', 'innovative', 'close-knit', 'tight-knit', 'and', 'of', 'expert', 'experienced', 'highly', 'skilled', 'engineering-led', 'hybrid', 'local', 'international']);
const NOT_A_NAME = /\b(you|we|i|us|our|will|is|are|be|who|which|that|with|for|this|where|while|help|work|build|lead)\b/i;
const TEAM_WORDS = 'team|squad|group|pod|tribe|org|organization|organisation|department|division|unit';
const DEPARTMENT_KINDS = new Set(['org', 'organization', 'organisation', 'department', 'division', 'unit']);

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const MAX_EVIDENCE = 300;

/** The description's sentences and lines, with their exact text (nothing is rewritten). */
export function sentences(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    for (const s of l.split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)) if (s.trim()) out.push(s.trim());
  }
  return out;
}
/** The exact sentence (cut around the match when long). */
function evidenceText(sentence, index = 0) {
  if (sentence.length <= MAX_EVIDENCE) return sentence;
  const start = Math.max(0, Math.min(index - 100, sentence.length - MAX_EVIDENCE));
  return sentence.slice(start, start + MAX_EVIDENCE).trim();
}
const ev = (text, source, explicit) => ({ text: String(text).slice(0, MAX_EVIDENCE), source, explicit });

/** "our talented Payments Platform" → "Payments Platform"; null when nothing that reads as a name is left. */
export function cleanTeamName(raw, companyName) {
  let words = clean(raw).replace(/^[,;:–—-]+|[,;:–—-]+$/g, '').split(' ').filter(Boolean);
  while (words.length && FILLER.has(words[0].toLowerCase().replace(/,$/, ''))) words.shift();
  // "Acme Payments" → "Payments" (the company itself is not a team)
  const company = norm(companyName);
  if (company && norm(words.join(' ')).startsWith(company + ' ')) words = words.slice(company.split(' ').length);
  words = words.map((w) => w.replace(/,$/, ''));
  const name = words.join(' ').trim();
  if (!name || name.length < 2 || name.length > 60 || words.length > 5) return null;
  if (company && norm(name) === company) return null;
  if (NOT_A_NAME.test(name) || !/\p{L}/u.test(name) || /^\d+$/.test(name)) return null;
  if (words.every((w) => FILLER.has(w.toLowerCase()))) return null;
  return name;
}
const titleCase = (s) => s.replace(/(^|[\s/&-])(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());

function addUnique(list, item, max) {
  const key = norm(item.name);
  const existing = list.find((x) => norm(x.name) === key);
  if (existing) {
    if (!existing.explicit && item.explicit) Object.assign(existing, item); // stated evidence beats inferred
    return;
  }
  if (list.length < max) list.push(item);
}

// ---------------------------------------------------------------------------------------------------------------
// Teams and departments
// ---------------------------------------------------------------------------------------------------------------
const TEAM_PATTERNS = [
  // "join our Payments Platform team", "joining the Data Engineering group"
  new RegExp(String.raw`\b(?:join|joining|joins)\s+(?:our|the|a|an)?\s*([\p{L}][\p{L}\p{N}&/+.,' -]{1,70}?)\s+(${TEAM_WORDS})\b`, 'giu'),
  // "you'll work in the Backend Infrastructure team", "as part of our Payments org" ("work with the X team" is
  // collaboration, not membership, so "with" is not a trigger)
  new RegExp(String.raw`\b(?:on|in|into|within|to|for|of|part of)\s+(?:our|the)\s+([\p{L}][\p{L}\p{N}&/+.,' -]{1,70}?)\s+(${TEAM_WORDS})\b`, 'giu'),
  // "The Risk Platform team is hiring", "Our Growth squad owns…" (capitalised names only)
  new RegExp(String.raw`(?:^|\b(?:[Tt]he|[Oo]ur)\s+(?:[\p{Ll}-]+,?\s+){0,3})(\p{Lu}[\p{L}\p{N}&/+.-]*(?:\s+(?:\p{Lu}[\p{L}\p{N}&/+.-]*|&|and|of))*)\s+(${TEAM_WORDS})\s+(?:is|are|builds?|owns?|works?|focuses|at|in|here|was)\b`, 'gu'),
];
const LABEL_LINE = /^\s*(team|squad|group|department|dept\.?|division|org(?:anization|anisation)?|business unit|function)\s*[:–—-]\s*([^\n.;|]{2,60}?)\s*$/i;

function classify(name, kindWord) {
  const lower = norm(name);
  if (DEPARTMENT_WORDS.has(lower)) return 'department';
  return DEPARTMENT_KINDS.has(String(kindWord).toLowerCase()) ? 'department' : 'team';
}

function extractTeams(job, company, notes) {
  const teams = [];
  const departments = [];
  const add = (name, kind, evidence) => {
    const item = { name: /^\p{Ll}/u.test(name) ? titleCase(name) : name, explicit: evidence.explicit, source: evidence.source, evidence };
    if (kind === 'department') addUnique(departments, item, MAX_SUGGESTED.departments);
    else addUnique(teams, item, MAX_SUGGESTED.teams + 1); // one extra to notice "too many"
  };

  for (const s of sentences(job.description)) {
    const label = s.match(LABEL_LINE);
    if (label) {
      const name = cleanTeamName(label[2], company?.name);
      if (name) add(name, /team|squad|group/i.test(label[1]) ? classify(name, 'team') : 'department', ev(s, 'job_description', true));
      continue;
    }
    for (const re of TEAM_PATTERNS) {
      re.lastIndex = 0;
      for (const m of s.matchAll(re)) {
        // A long capture may hold several clauses ("in Bengaluru, and join our Payments"): keep the part after the last comma.
        const raw = m[1].split(/,\s*(?:and\s+)?|\s+and\s+(?=our|the)/i).pop();
        const name = cleanTeamName(raw, company?.name);
        if (!name) continue;
        add(name, classify(name, m[2]), ev(evidenceText(s, m.index), 'job_description', true));
      }
    }
  }

  // The structured department field (from the posting's ATS or the parser).
  for (const part of String(job.department || '').split(/\s*(?:[>/|,]|\s-\s)\s*/)) {
    const name = cleanTeamName(part, company?.name);
    if (!name) continue;
    add(name, 'department', ev(`department: ${job.department}`, 'job_department', true));
  }

  for (const t of teams) {
    const i = departments.findIndex((d) => norm(d.name) === norm(t.name));
    if (i >= 0) departments.splice(i, 1);
  }
  if (teams.length > MAX_SUGGESTED.teams) {
    teams.length = MAX_SUGGESTED.teams;
    notes.push('Many teams are mentioned; only the first few are suggested. Check which team this role belongs to.');
  } else if (teams.length > 1) notes.push(`${teams.length} teams are mentioned; check which one this role belongs to.`);
  if (!teams.length) notes.push('No team is named in the job description.');

  // Inferred department, only when none is stated.
  if (!departments.length) {
    const byCategory = CATEGORY_DEPARTMENT[job.job_category];
    const byTitle = TITLE_DEPARTMENT.find(([re]) => re.test(job.title || ''))?.[1];
    const guess = byTitle && byTitle !== 'Engineering' ? byTitle : byCategory || byTitle;
    if (guess) {
      const fromTitle = guess === byTitle;
      addUnique(departments, { name: guess, explicit: false, source: fromTitle ? 'job_title' : 'job_category', evidence: ev(fromTitle ? job.title : `job category: ${job.job_category}`, fromTitle ? 'job_title' : 'job_category', false) }, MAX_SUGGESTED.departments);
      notes.push(`No department is stated; "${guess}" is inferred from the job ${fromTitle ? 'title' : 'category'}.`);
    }
  }
  return { teams, departments };
}

// ---------------------------------------------------------------------------------------------------------------
// Work mode, seniority, roles
// ---------------------------------------------------------------------------------------------------------------
const MODE_PHRASES = [
  ['remote', /\b(fully remote|remote[- ]first|100% remote|remote[- ]only|work from anywhere|remote (?:role|position|job|opportunity)|(?:this|the) (?:role|position) is remote|can be remote)\b/i],
  ['hybrid', /\b(hybrid(?: role| position| working| work| model| setup)?|\d+ days? (?:a|per) week in (?:the )?office)\b/i],
  ['onsite', /\b(on[- ]?site|in[- ]office (?:role|position)|office[- ]based|fully in[- ]office|5 days (?:a|per) week in (?:the )?office)\b/i],
];
function extractWorkMode(job, notes) {
  if (job.workplace_type) return { value: job.workplace_type, ...ev(`workplace type: ${job.workplace_type}`, 'job_workplace_type', true) };
  const fromLocation = statedWorkMode({ location: job.location });
  if (fromLocation) return { value: fromLocation, ...ev(job.location, 'job_location', true) };
  const found = [];
  for (const s of sentences(job.description)) {
    for (const [mode, re] of MODE_PHRASES) {
      const m = s.match(re);
      if (m && !found.some((f) => f.value === mode)) found.push({ value: mode, ...ev(evidenceText(s, m.index), 'job_description', true) });
    }
  }
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    // "Remote or hybrid" postings: the most flexible mode wins (it never narrows the search), and the ambiguity is noted.
    notes.push(`The description mentions more than one work mode (${found.map((f) => f.value).join(', ')}); the most flexible is used.`);
    return found.find((f) => f.value === 'remote') || found.find((f) => f.value === 'hybrid') || found[0];
  }
  notes.push('No work mode is stated.');
  return null;
}

const TITLE_SENIORITY = [
  ['intern', /\b(intern|internship)\b/i],
  ['director', /\b(director|vp|vice president|head of)\b/i],
  ['manager', /\bmanager\b/i],
  ['principal', /\bprincipal\b/i],
  ['staff', /\bstaff\b/i],
  ['lead', /\b(lead|tech lead)\b/i],
  ['senior', /\b(senior|sr\.?)\b|\b(iii|3)\b/i],
  ['entry', /\b(junior|jr\.?|graduate|entry[- ]level|associate|new grad)\b|\b(i|1)\s*$/i],
  ['mid', /\b(ii|2)\b|\bmid[- ]level\b/i],
];
function extractSeniority(job) {
  if (job.seniority_level) return { value: job.seniority_level, ...ev(`seniority: ${job.seniority_level}`, 'job_seniority', true) };
  const hit = TITLE_SENIORITY.find(([, re]) => re.test(job.title || ''));
  return hit ? { value: hit[0], ...ev(job.title, 'job_title', true) } : null;
}

const REPORTS_TO = /\breport(?:s|ing)?\s+(?:directly\s+)?(?:in)?to\s+(?:the|our|a|an)?\s*([\p{L}][\p{L} &/-]{2,50}?)(?=\s*(?:[,.;()]|\s+(?:who|and|on|in|of|for|at)\b|$))/iu;
function extractRoles(job, seniority, notes) {
  const roles = [];
  for (const s of sentences(job.description)) {
    const m = s.match(REPORTS_TO);
    if (!m) continue;
    const role = clean(m[1]);
    const level = classifyLevel(role);
    if (['other', 'executive', 'hr', 'sales_marketing'].includes(level)) continue;
    addUnique(roles, { name: titleCase(role), explicit: true, source: 'job_description', evidence: ev(evidenceText(s, m.index), 'job_description', true) }, MAX_SUGGESTED.roles);
  }
  // Default roles to look for, by the job's level and area (inferred: the job doesn't say who to contact).
  const area = CATEGORY_ROLE[job.job_category] || [];
  const senior = area.find((r) => /^Senior /.test(r)) || (area[0] ? `Senior ${area[0]}` : 'Senior Software Engineer');
  const level = seniority?.value;
  const defaults = ['manager', 'director'].includes(level) ? ['Engineering Director', 'Engineering Manager', senior] : ['Engineering Manager', 'Tech Lead', senior];
  if (['intern', 'entry', 'mid'].includes(level)) defaults.push(area.find((r) => !/^Senior /.test(r)) || 'Software Engineer');
  const why = level ? `the job's level (${level})${area.length ? ` and area (${String(job.job_category).replace(/_/g, ' ')})` : ''}` : area.length ? `the job's area (${String(job.job_category).replace(/_/g, ' ')})` : 'the default roles for an engineering job';
  for (const r of defaults) addUnique(roles, { name: r, explicit: false, source: level || area.length ? 'job_title' : 'default', evidence: ev(job.title ? `${job.title} → ${r} (from ${why})` : `${r} (from ${why})`, level || area.length ? 'job_title' : 'default', false) }, MAX_SUGGESTED.roles);
  if (!roles.some((r) => r.explicit)) notes.push('The posting does not say who the role reports to; the roles to look for are suggested from its title and level.');
  return roles;
}

// ---------------------------------------------------------------------------------------------------------------
// Locations and location mode
// ---------------------------------------------------------------------------------------------------------------
const PLACE = String.raw`\p{Lu}[\p{L}.'-]+(?:(?:\s+|,\s*)(?:\p{Lu}[\p{L}.'-]+|[A-Z]{2,3}))*`;
const TEAM_LOCATION_PATTERNS = [
  // "The team is based in Bengaluru", "our engineers are located in Berlin, Germany", "team based out of London"
  [new RegExp(String.raw`\b(?:team|teams|engineers|engineering|squad|group|we)\s+(?:is|are)?\s*(?:primarily\s+|mostly\s+)?(?:based|located|sits?|distributed)\s+(?:in|out of|across|between)\s+(${PLACE}(?:\s+(?:and|&)\s+${PLACE})?)`, 'u'), 'team'],
  // "our Bengaluru-based team", "a London based engineering team"
  [new RegExp(String.raw`\b(${PLACE})[- ]based\s+(?:\p{L}+\s+)?(?:team|engineers|engineering|squad|group|office)`, 'u'), 'team'],
  // "from our Bengaluru office", "our Berlin engineering hub"
  [new RegExp(String.raw`\bour\s+(${PLACE})\s+(?:office|hub|engineering (?:hub|center|centre|office)|tech (?:hub|center|centre))`, 'u'), 'team'],
  // "This role is based in Pune", "The position is located in Austin, TX", "you will be based in Dublin"
  [new RegExp(String.raw`\b(?:this|the)\s+(?:role|position|job)\s+(?:is|will be)\s+(?:based|located)\s+(?:in|out of)\s+(${PLACE})|\byou(?:'ll| will)\s+be\s+(?:based|located)\s+(?:in|out of)\s+(${PLACE})`, 'u'), 'job'],
];
const REMOTE_REGION = /\bremote\b\s*(?:\(|[-–—,:]|\s(?:in|within|across|from)\s)?\s*(United States|USA|US|Europe|EU|EMEA|UK|United Kingdom|India|Canada|APAC|Asia|LATAM|Latin America|North America|Germany|anywhere|worldwide|global(?:ly)?)\b/i;
const NOT_PLACE = new Set(['Remote', 'Hybrid', 'Onsite', 'Office', 'The', 'Our', 'We', 'Team', 'Engineering', 'A', 'An', 'This', 'Monday', 'Friday', 'January']);

const cityOf = (loc) => norm(String(loc).split(',')[0]);
const regionOf = (loc) => {
  const parts = String(loc).split(',').map((p) => p.trim()).filter(Boolean);
  return norm(parts.length > 1 ? parts[parts.length - 1] : parts[0]);
};

/** Split a location field ("Bengaluru, India; London, UK / Remote") into separate places. */
export function splitLocations(value) {
  return String(value || '')
    .split(/\s*(?:;|\||\n|\s\/\s|\s+or\s+|\s+&\s+)\s*/i)
    .map((s) => clean(s).replace(/^[-–—,]+|[-–—,]+$/g, '').trim())
    .filter((s) => s.length >= 2 && s.length <= 80);
}

function extractLocations(job, workMode, notes) {
  const locations = [];
  const add = (name, kind, evidence) => {
    const isRemote = /\b(remote|anywhere|worldwide)\b/i.test(name);
    // The same city stated twice ("Bengaluru, India" and "the team is based in Bengaluru") is one place.
    const city = cityOf(name);
    if (!isRemote && locations.some((l) => l.kind !== 'remote' && (cityOf(l.name) === city || locationMatches(l.name, city)))) return;
    addUnique(locations, { name, kind: isRemote ? 'remote' : kind, explicit: true, source: evidence.source, evidence }, MAX_SUGGESTED.locations);
  };
  for (const part of splitLocations(job.location)) add(part, 'job', ev(job.location, 'job_location', true));
  for (const s of sentences(job.description)) {
    for (const [re, kind] of TEAM_LOCATION_PATTERNS) {
      const m = s.match(re);
      let place = m && clean(m[1] || m[2]);
      while (place && NOT_PLACE.has(place.split(/[ ,]/)[0])) place = place.replace(/^\S+[ ,]*/, '');
      if (!place) continue;
      for (const p of place.split(/\s+(?:and|&)\s+/)) add(p.replace(/[.,]+$/, ''), kind, ev(evidenceText(s, m.index), 'job_description', true));
    }
    const r = s.match(REMOTE_REGION);
    if (r) add(`Remote (${r[1]})`, 'remote', ev(evidenceText(s, r.index), 'job_description', true));
  }
  if (!locations.length) notes.push('No location is stated.');
  return locations;
}

/** The suggested location mode: filter for one place, signal for remote or multi-country roles, any without a location. */
export function suggestLocationMode(locations, workMode) {
  const places = locations.filter((l) => l.kind !== 'remote');
  const regions = new Set(places.map((l) => regionOf(l.name)));
  if (workMode?.value === 'remote' || locations.some((l) => l.kind === 'remote')) return { mode: 'signal', reason: 'Remote role: location is used to rank people, never to exclude them.' };
  if (!places.length) return { mode: 'any', reason: 'The job states no location, so people are not filtered by location.' };
  if (regions.size > 1 || places.length > 2) return { mode: 'signal', reason: 'The role spans several locations or countries: location is used to rank people, never to exclude them.' };
  return { mode: 'filter', reason: `Single location (${places.map((l) => l.name).join(' / ')}): searches are focused there, and people who list a different location are skipped. People with no stated location are kept.` };
}

// ---------------------------------------------------------------------------------------------------------------

/** Which job details the suggestions depend on (refreshed when any changes). */
export function suggestionsHash(job, company) {
  const basis = [EXTRACTOR_VERSION, job.title, job.description, job.location, job.workplace_type, job.department, job.seniority_level, job.job_category, company?.name].map((v) => v ?? '').join('\u0000');
  return crypto.createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

/** All suggestions for a job. Pure: no database, no network. */
export function extractTargeting(job, company = null) {
  const notes = [];
  if (!String(job.description || '').trim()) notes.push('No job description saved: suggestions come from the title and structured fields only.');
  const { teams, departments } = extractTeams(job, company, notes);
  const work_mode = extractWorkMode(job, notes);
  const seniority = extractSeniority(job);
  const roles = extractRoles(job, seniority, notes);
  const locations = extractLocations(job, work_mode, notes);
  const { mode, reason } = suggestLocationMode(locations, work_mode);
  return { teams, departments, roles, locations, location_mode: mode, location_mode_reason: reason, work_mode, seniority, notes, version: EXTRACTOR_VERSION, hash: suggestionsHash(job, company) };
}

/**
 * Does a stated location (e.g. a contact's "Bangalore, Karnataka") match any of these target places? Uses the matcher's
 * place aliases (Bengaluru/Bangalore, Gurugram/Gurgaon…). Remote targets are not places, and no target or no stated
 * location counts as a match (unknown is never excluded).
 */
export function locationMatchesAny(location, targets) {
  const places = targets.filter((t) => t.kind !== 'remote').map((t) => t.name);
  if (!location || !places.length) return true;
  return places.some((p) => {
    const parts = String(p).split(',').map((x) => x.trim()).filter(Boolean);
    // The city (first part) or, for a country/region-only target, the whole value.
    return locationMatches(location, parts[0]) || (parts.length === 1 && containsPhrase(location, p));
  });
}
