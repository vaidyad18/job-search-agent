import { detectSkills, detectExperience } from '../jobs/keywords.js';
import { TITLE_ABBREVIATIONS, PHRASE_REWRITES, ROLE_NOUNS, LEVEL_WORDS, ROLE_FAMILIES, SKILL_ALIASES, EXTRA_SKILLS, LOCATION_ALIASES } from './vocabulary.js';

/**
 * Deterministic, explainable relevance scoring (no AI, no network). Same job + same preferences → same result.
 *
 * Each component scores 0–1 and is weighted. A component counts only when the user set that preference. When the
 * posting does not state the detail, the component gets UNKNOWN_CREDIT (partial credit) and is listed as a gap, so
 * incomplete postings are neither rejected nor scored as perfect. Reasons only quote what is in the posting.
 */
export const SCORING_VERSION = 2; // 2: unrelated role families never earn title credit; soft exclusions by default
export const DEFAULT_WEIGHTS = Object.freeze({ title: 35, skills: 25, location: 15, work_mode: 10, employment: 5, experience: 10 });
export const UNKNOWN_CREDIT = 0.5;
export const AVOID_PENALTY = 10; // points per avoided skill found, at most 2× (never rejects on its own)
/** Below this share of known weight a score is "limited": it is labelled so and can never read as a strong match. */
export const LIMITED_COVERAGE = 0.5;
/** "Strong" also needs most of the weight known: half credit for unstated details must not add up to a strong label. */
export const STRONG_MIN_COVERAGE = 0.75;
/**
 * Preferences that can exclude a job from discovery, each only when the user turns on "required" for it. By default
 * every preference is a soft signal: a mismatch lowers the score but the job still reaches the feed.
 */
export const STRICT_KEYS = Object.freeze(['title', 'location', 'work_mode', 'employment']);
export const DEFAULT_STRICT = Object.freeze({ title: false, location: false, work_mode: false, employment: false });
const LABELS = { title: 'Role', skills: 'Skills', location: 'Location', work_mode: 'Work mode', employment: 'Employment type', experience: 'Experience' };
const WORK_MODE = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
const EMPLOYMENT = { full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', internship: 'Internship', temporary: 'Temporary', other: 'Other' };

// ---------------------------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------------------------
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word, case-insensitive phrase match ("go" does not match "google"; "c++" and "node.js" still work). */
export function containsPhrase(text, phrase) {
  return containsNormalized(norm(text), phrase);
}
// Compiled phrase patterns, reused across jobs (rescoring thousands of postings re-tests the same few hundred phrases).
const PHRASE_RE = new Map();
function phraseRe(p) {
  let re = PHRASE_RE.get(p);
  if (!re) {
    if (PHRASE_RE.size > 5000) PHRASE_RE.clear(); // bounded: user preferences add phrases over time
    re = new RegExp(`(^|[^a-z0-9])${escapeRe(p)}($|[^a-z0-9+#])`, 'i');
    PHRASE_RE.set(p, re);
  }
  return re;
}
/** containsPhrase for text already passed through norm(): lets one posting be normalized once for many phrases. */
function containsNormalized(normText, phrase) {
  const p = norm(phrase);
  return p ? phraseRe(p).test(normText) : false;
}

const ROLE_NOUN_SET = new Set(ROLE_NOUNS);
const LEVEL_SET = new Set(LEVEL_WORDS);

/** Title → normalized tokens (abbreviations expanded, "developer"/"programmer" → "engineer"). */
export function titleTokens(title, { keepLevel = false } = {}) {
  let s = String(title || '').toLowerCase();
  for (const [re, to] of PHRASE_REWRITES) s = s.replace(re, to);
  s = s.replace(/[^a-z0-9#+]+/g, ' ');
  const out = [];
  for (const t of s.split(' ').filter(Boolean)) {
    const expanded = (TITLE_ABBREVIATIONS[t] ?? t).split(' ');
    for (const e of expanded) {
      const word = ROLE_NOUN_SET.has(e) ? 'engineer' : e;
      if (!keepLevel && LEVEL_SET.has(word)) continue;
      out.push(word);
    }
  }
  return out;
}
export const normalizeTitle = (title, opts) => titleTokens(title, opts).join(' ');

const FAMILY_BY_ID = new Map(ROLE_FAMILIES.map((f) => [f.id, f]));
const FAMILY_PHRASES = ROLE_FAMILIES.map((f) => ({ family: f, phrases: f.phrases.map((p) => normalizeTitle(p)) }));

/** Role families a title belongs to (most specific first). */
export function roleFamilies(title) {
  const t = ` ${normalizeTitle(title)} `;
  const hits = FAMILY_PHRASES.filter(({ phrases }) => phrases.some((p) => t.includes(` ${p} `))).map(({ family }) => family);
  return hits.sort((a, b) => (b.parent ? 1 : 0) - (a.parent ? 1 : 0));
}
/** A broader / narrower family ("software" ↔ "backend"). Sibling specialisations (backend ↔ frontend) are not related. */
const related = (a, b) => a.id === b.parent || b.id === a.parent;
/** Both titles belong to known role families and none of them is the same or related. */
const unrelatedFamilies = (tf, jf) => tf.length > 0 && jf.length > 0 && !tf.some((f) => jf.some((g) => g.id === f.id || related(f, g)));
/** Is this job title in a known role family that has nothing to do with any of the target roles? */
export function titleInUnrelatedFamily(targets, title) {
  const jf = roleFamilies(title);
  if (!jf.length) return false;
  const tfs = targets.map((t) => roleFamilies(t)).filter((f) => f.length);
  return tfs.length > 0 && tfs.length === targets.length && tfs.every((tf) => unrelatedFamilies(tf, jf));
}
const GENERIC_TITLE_WORDS = new Set(['engineer', 'and', 'of', 'the', 'in', 'for', 'with', 'team', 'staff', 'member', 'technical', 'specialist', 'consultant', 'analyst', 'manager', 'head', 'officer', 'executive', 'operator', 'assistant', 'remote', 'contract']);

/**
 * How well a job title fits one target role: { score 0–1, reason } or null.
 *  1.0  the target role's words appear in the title ("Backend Engineer" in "Senior Backend Developer")
 *  0.85 same role family ("Backend Engineer" ~ "Node.js Developer")
 *  0.6  a broader / narrower family ("Software Engineer" ~ "Backend Engineer")
 *  ≤0.5 shared role words ("Platform Engineer" ~ "Data Platform Engineer")
 */
export function titleSimilarity(target, title) {
  const tt = normalizeTitle(target);
  const jt = normalizeTitle(title);
  if (!tt || !jt) return null;
  const tf = roleFamilies(target);
  const jf = roleFamilies(title);
  // Safeguard: two titles in unrelated role families never earn title credit, whatever words they share.
  if (unrelatedFamilies(tf, jf)) return null;
  if (` ${jt} `.includes(` ${tt} `)) return { score: 1, reason: `Title matches “${target}”` };
  const same = tf.find((f) => jf.some((g) => g.id === f.id));
  if (same) return { score: 0.85, reason: `Related title: “${title}” is ${same.label}, like “${target}”` };
  const rel = tf.find((f) => jf.some((g) => related(f, g)));
  if (rel) {
    const g = jf.find((x) => related(rel, x));
    return { score: 0.6, reason: `Related role category: “${title}” (${g.label}) and “${target}” (${rel.label})` };
  }
  // Shared words only between titles of the same kind ("Platform Engineer" ~ "Data Platform Engineer"), never a lone
  // generic word across kinds ("Data Engineer" vs "Data Entry Operator").
  if (tt.split(' ').includes('engineer') !== jt.split(' ').includes('engineer')) return null;
  const a = new Set(tt.split(' ').filter((w) => !GENERIC_TITLE_WORDS.has(w)));
  const b = new Set(jt.split(' ').filter((w) => !GENERIC_TITLE_WORDS.has(w)));
  const shared = [...a].filter((w) => b.has(w));
  if (shared.length && a.size) {
    const s = 0.5 * (shared.length / a.size);
    if (s >= 0.25) return { score: s, reason: `Title shares “${shared.join(' ')}” with “${target}”` };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------------------------------------------
const CANONICAL = new Map();
for (const [canon, aliases] of Object.entries(SKILL_ALIASES)) {
  CANONICAL.set(canon.toLowerCase(), canon);
  for (const a of aliases) CANONICAL.set(a.toLowerCase(), canon);
}
/** "nodejs" → "Node.js"; unknown skills keep the user's spelling. */
export const canonicalSkill = (s) => CANONICAL.get(norm(s)) || String(s).trim();
const spellings = (skill) => {
  const canon = canonicalSkill(skill);
  return [...new Set([skill, canon, ...(SKILL_ALIASES[canon] || [])].map(norm))].filter((x) => x.length > 1);
};
// Aliases too ambiguous to look for in free text (they are only used to understand what the user typed).
const TEXT_UNSAFE = new Set(['node', 'ml', 'mongo']);
const EXTRA_PATTERNS = [...EXTRA_SKILLS, ...Object.keys(SKILL_ALIASES)].map((s) => [canonicalSkill(s), spellings(s).filter((x) => !TEXT_UNSAFE.has(x))]);

/** Skills stated in the posting: the job's extracted skill lists, plus skills named in its title and description. */
export function jobSkills(job) {
  const text = `${job.title || ''}\n${job.description || ''}`;
  const found = new Map();
  const add = (s) => s && found.set(canonicalSkill(s).toLowerCase(), canonicalSkill(s));
  for (const s of [...(job.required_skills || []), ...(job.nice_to_have_skills || []), ...(job.tech_stack || [])]) add(s);
  if (job.description || job.title) {
    for (const s of detectSkills(text)) add(s);
    const normText = norm(text);
    for (const [canon, forms] of EXTRA_PATTERNS) if (forms.some((f) => containsNormalized(normText, f))) add(canon);
  }
  return found;
}
/** Is this user skill stated in the posting? */
function hasSkill(job, skills, userSkill) {
  if (skills.has(canonicalSkill(userSkill).toLowerCase())) return true;
  const text = `${job.title || ''}\n${job.description || ''}`;
  return spellings(userSkill).filter((x) => !TEXT_UNSAFE.has(x)).some((f) => containsPhrase(text, f));
}
const listText = (l) => (l.length <= 1 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);

// ---------------------------------------------------------------------------------------------------------------
// Location and work mode
// ---------------------------------------------------------------------------------------------------------------
const placeForms = (pref) => LOCATION_ALIASES[norm(pref)] || [norm(pref)];
export function locationMatches(jobLocation, pref) {
  return placeForms(pref).some((f) => containsPhrase(jobLocation, f));
}
/** Work mode stated by the posting: its structured field, else "Remote"/"Hybrid" written in its location. */
export function statedWorkMode(job) {
  if (job.workplace_type) return job.workplace_type;
  if (containsPhrase(job.location, 'remote')) return 'remote';
  if (containsPhrase(job.location, 'hybrid')) return 'hybrid';
  return null;
}

/** Experience the posting asks for: its structured fields, else an explicit "3+ years" / "2-4 years" in the text. */
export function statedExperience(job) {
  const min = job.experience_min != null ? Number(job.experience_min) : null;
  const max = job.experience_max != null ? Number(job.experience_max) : null;
  if (min != null || max != null) return { min, max, text: job.experience_text || null };
  if (!job.description) return null;
  const d = detectExperience(job.description);
  return d.min != null ? d : null;
}
const yrs = (e) => (e.max != null && e.min != null && e.max !== e.min ? `${e.min}–${e.max} years` : e.min != null ? `${e.min}+ years` : `up to ${e.max} years`);

// ---------------------------------------------------------------------------------------------------------------
// The scorer
// ---------------------------------------------------------------------------------------------------------------
const hasAny = (l) => Array.isArray(l) && l.length > 0;

/**
 * Score one job against the preferences.
 * Returns {
 *   score: 0–100 or null (no preferences to compare), quality, coverage (share of weight the posting could be judged on),
 *   components: [{ key, label, weight, points, status: match|partial|mismatch|unknown, detail }],
 *   reasons, matched_skills, missing_skills, avoided_skills, gaps, mismatches,
 *   gate: null or the reason discovery should skip this job: an explicit mismatch with a preference the user marked
 *         as required (prefs.strict). With the default settings nothing is ever gated.
 * }
 */
export function scoreJob(job, prefs = {}) {
  const weights = { ...DEFAULT_WEIGHTS, ...(prefs.weights || {}) };
  const strict = { ...DEFAULT_STRICT, ...(prefs.strict || {}) };
  const components = [];
  const reasons = [];
  const gaps = [];
  const mismatches = [];
  let gate = null;
  const add = (key, value, status, detail) => components.push({ key, label: LABELS[key], weight: weights[key], value, status, detail });

  // Role / title
  const roles = prefs.keywords || [];
  if (hasAny(roles)) {
    const best = roles.map((r) => ({ r, m: titleSimilarity(r, job.title) })).filter((x) => x.m).sort((a, b) => b.m.score - a.m.score)[0];
    if (best) {
      add('title', best.m.score, best.m.score >= 0.85 ? 'match' : 'partial', best.m.reason);
      reasons.push(best.m.reason);
    } else {
      // A description that mentions a target role only helps a title of no known family ("Member of Technical Staff"),
      // never a title in an unrelated family ("Data Scientist … works with backend engineers").
      const inDesc = job.description && !titleInUnrelatedFamily(roles, job.title) ? roles.find((r) => containsPhrase(job.description, r)) : null;
      if (inDesc) {
        const reason = `Description mentions “${inDesc}”`;
        add('title', 0.4, 'partial', reason);
        reasons.push(reason);
      } else if (!job.title && !job.description) add('title', UNKNOWN_CREDIT, 'unknown', 'No title in the posting');
      else {
        const why = `“${job.title || 'This job'}” is not related to your target roles`;
        add('title', 0, 'mismatch', why);
        mismatches.push(why);
        if (strict.title) gate = gate || `None of your titles or keywords appear in “${job.title || 'this job'}”`;
      }
    }
  }

  // Skills
  const wanted = (prefs.preferred_skills || []).map(canonicalSkill);
  const skills = jobSkills(job);
  const matched = wanted.filter((s) => hasSkill(job, skills, s));
  if (hasAny(wanted)) {
    if (!skills.size && !job.description) {
      add('skills', UNKNOWN_CREDIT, 'unknown', 'The posting lists no skills');
      gaps.push('Skills not listed in the posting');
    } else if (matched.length) {
      const v = Math.min(1, matched.length / Math.min(wanted.length, 4));
      const detail = `Skills match ${listText(matched)}`;
      add('skills', v, v >= 0.75 ? 'match' : 'partial', detail);
      reasons.push(detail);
    } else {
      add('skills', 0, 'mismatch', 'None of your preferred skills are mentioned');
      mismatches.push('None of your preferred skills are mentioned');
    }
  }
  const avoided = (prefs.avoid_skills || []).map(canonicalSkill).filter((s) => hasSkill(job, skills, s));
  for (const s of avoided) mismatches.push(`Mentions ${s} (a skill you want to avoid)`);

  // Location
  const workModes = prefs.workplace_types || [];
  const mode = statedWorkMode(job);
  const locations = prefs.locations || [];
  if (hasAny(locations)) {
    if (!job.location) {
      add('location', UNKNOWN_CREDIT, 'unknown', 'Location not stated');
      gaps.push('Location not stated');
    } else {
      const hit = locations.find((l) => locationMatches(job.location, l));
      if (hit) {
        const r = `Location matches ${hit}`;
        add('location', 1, 'match', r);
        reasons.push(r);
      } else if (workModes.includes('remote') && mode === 'remote') {
        add('location', 1, 'match', 'Remote role (you accept remote work)');
        reasons.push('Remote role (you accept remote work)');
      } else {
        const why = `Location “${job.location}” is not one of your locations`;
        add('location', 0, 'mismatch', why);
        mismatches.push(why);
        if (strict.location) gate = gate || why;
      }
    }
  }

  // Work mode
  if (hasAny(workModes)) {
    if (!mode) {
      add('work_mode', UNKNOWN_CREDIT, 'unknown', 'Work mode not stated');
      gaps.push('Work mode not stated');
    } else if (workModes.includes(mode)) {
      const r = `Work mode matches ${WORK_MODE[mode]}`;
      add('work_mode', 1, 'match', r);
      reasons.push(r);
    } else {
      const why = `${WORK_MODE[mode]} work is not one of your work modes`;
      add('work_mode', 0, 'mismatch', why);
      mismatches.push(why);
      if (strict.work_mode) gate = gate || why;
    }
  }

  // Employment type
  const types = prefs.employment_types || [];
  if (hasAny(types)) {
    if (!job.employment_type) {
      add('employment', UNKNOWN_CREDIT, 'unknown', 'Employment type not stated');
      gaps.push('Employment type not stated');
    } else if (types.includes(job.employment_type)) {
      const r = `Employment type matches ${EMPLOYMENT[job.employment_type] || job.employment_type}`;
      add('employment', 1, 'match', r);
      reasons.push(r);
    } else {
      const why = `${EMPLOYMENT[job.employment_type] || job.employment_type} is not one of your employment types`;
      add('employment', 0, 'mismatch', why);
      mismatches.push(why);
      if (strict.employment) gate = gate || why;
    }
  }

  // Experience (the user's range vs what the posting explicitly asks for)
  const uMin = prefs.experience_min ?? null;
  const uMax = prefs.experience_max ?? null;
  if (uMin != null || uMax != null) {
    const e = statedExperience(job);
    if (!e) {
      add('experience', UNKNOWN_CREDIT, 'unknown', 'Experience requirement not stated');
      gaps.push('Experience requirement not stated');
    } else {
      const jMin = e.min ?? 0;
      const jMax = e.max ?? Infinity;
      const you = uMin != null && uMax != null ? `${uMin}–${uMax} years` : uMin != null ? `${uMin}+ years` : `up to ${uMax} years`;
      if ((uMax == null || jMin <= uMax) && (uMin == null || jMax >= uMin)) {
        const r = `Experience fits: asks for ${yrs(e)} (you: ${you})`;
        add('experience', 1, 'match', r);
        reasons.push(r);
      } else if (uMax != null && jMin > uMax) {
        const gap = jMin - uMax;
        const why = `Asks for ${yrs(e)}; you set ${you}`;
        add('experience', gap <= 1 ? 0.5 : 0, gap <= 1 ? 'partial' : 'mismatch', why);
        mismatches.push(why);
      } else {
        const why = `Role is for ${yrs(e)}; you set ${you}`;
        add('experience', 0.5, 'partial', why);
        mismatches.push(why);
      }
    }
  }

  // Experience keywords: a positive signal only, never part of the score.
  for (const k of prefs.experience_keywords || []) if (containsPhrase(job.title, k) || containsPhrase(job.description, k)) reasons.push(`Mentions “${k}”`);

  const active = components.filter((c) => c.weight > 0);
  const total = active.reduce((a, c) => a + c.weight, 0);
  let score = null;
  let coverage = null;
  if (total > 0) {
    const raw = active.reduce((a, c) => a + c.weight * c.value, 0) / total;
    score = Math.max(0, Math.round(raw * 100) - Math.min(avoided.length, 2) * AVOID_PENALTY);
    coverage = Math.round((active.filter((c) => c.status !== 'unknown').reduce((a, c) => a + c.weight, 0) / total) * 100) / 100;
  }
  for (const c of components) {
    c.points = total > 0 && c.weight > 0 ? Math.round((c.weight / total) * c.value * 100) : 0;
    c.max = total > 0 && c.weight > 0 ? Math.round((c.weight / total) * 100) : 0;
  }
  return {
    score,
    quality: qualityOf(score, coverage),
    coverage,
    components,
    reasons,
    matched_skills: matched,
    missing_skills: hasAny(wanted) && (skills.size || job.description) ? wanted.filter((s) => !matched.includes(s)) : [],
    avoided_skills: avoided,
    gaps,
    mismatches,
    gate,
  };
}

/**
 * Match-quality label. "limited" when less than half of the weight could be judged from the posting. "strong" needs at
 * least 75% of the weight known, so a sparse posting never looks as confidently matched as a detailed one.
 */
export function qualityOf(score, coverage) {
  if (score == null) return 'unscored';
  const limited = coverage != null && coverage < LIMITED_COVERAGE;
  const confident = coverage == null || coverage >= STRONG_MIN_COVERAGE;
  const base = score >= 80 && confident ? 'strong' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'weak';
  return limited ? `${base}_limited` : base;
}

export const familyLabel = (id) => FAMILY_BY_ID.get(id)?.label || id;
