/**
 * Display helpers for the deterministic relevance score the server computes (GET /api/job-feed returns it as
 * `match` on each job; GET /api/job-feed/:id/match returns one). Nothing here scores anything: it only presents what
 * the server stated, so every reason shown comes from the posting and the user's preferences.
 */

const QUALITY = {
  strong: { label: 'Strong match', tone: 'green' },
  good: { label: 'Good match', tone: 'indigo' },
  fair: { label: 'Fair match', tone: 'amber' },
  weak: { label: 'Weak match', tone: 'red' },
};

/** "good_limited" → { label: 'Good match', tone, limited: true }; null/unscored → null. */
export function qualityInfo(quality) {
  if (!quality || quality === 'unscored') return null;
  const limited = quality.endsWith('_limited');
  const base = QUALITY[limited ? quality.slice(0, -'_limited'.length) : quality];
  return base ? { ...base, limited } : null;
}

export const LIMITED_HINT = 'The posting leaves out much of what you set preferences for, so this score is less certain.';

/** The compact summary a job card shows, or null when there is nothing to show (no preferences set). */
export function matchSummary(match, { skills = 4, reasons = 2 } = {}) {
  if (!match || match.score == null) return null;
  const q = qualityInfo(match.quality);
  const matched = match.matched_skills || [];
  // The skills line already lists matched skills, so skill reasons are not repeated as "key reasons".
  const keyReasons = (match.reasons || []).filter((r) => !/^Skills?:|skills? match/i.test(r)).slice(0, reasons);
  const concern = (match.mismatches || [])[0] || null;
  return {
    score: match.score,
    label: q?.label || 'Match',
    tone: q?.tone || 'gray',
    limited: !!q?.limited,
    skills: matched.slice(0, skills),
    moreSkills: Math.max(0, matched.length - skills),
    reasons: keyReasons,
    concern,
    moreConcerns: Math.max(0, (match.mismatches || []).length - 1),
  };
}

const STATUS = {
  match: { label: 'Matches', tone: 'green' },
  partial: { label: 'Partly matches', tone: 'amber' },
  mismatch: { label: 'Does not match', tone: 'red' },
  unknown: { label: 'Not stated', tone: 'gray' },
};
export const statusInfo = (s) => STATUS[s] || STATUS.unknown;

/** Rows for the detailed breakdown: each scored part with the points it earned out of its share. */
export function componentRows(match) {
  return (match?.components || []).map((c) => ({
    key: c.key,
    label: c.label,
    // "Not stated" already says it; the gaps list repeats the specifics.
    detail: c.status === 'unknown' ? null : c.detail || null,
    status: statusInfo(c.status),
    points: c.points,
    max: c.max,
  }));
}

/** "82%" of the weight could be judged from the posting. */
export const coverageText = (coverage) => (coverage == null ? null : `${Math.round(coverage * 100)}% of what you care about is stated in the posting`);

/**
 * The confidence chip shown next to every score: how much of the posting could be judged. Sparse postings are
 * flagged as limited so their score is not read as confidently as a detailed posting's.
 */
export function coverageChip(match) {
  if (!match || match.score == null || match.coverage == null) return null;
  const pct = Math.round(match.coverage * 100);
  const limited = !!qualityInfo(match.quality)?.limited;
  return { limited, tone: limited ? 'amber' : 'gray', text: limited ? `Limited info · ${pct}% stated` : `${pct}% stated`, title: limited ? LIMITED_HINT : `${pct}% of what you set preferences for is stated in the posting` };
}

/** "Most relevant" ranking, shown apart from the score: "Ranked 90 · score 100 − 10 for age". */
export function rankingText(ranking) {
  if (!ranking) return null;
  const adj = Number(ranking.age_adjustment) || 0;
  return adj > 0 ? `Ranked ${fmt(ranking.ranking_score)} · score ${ranking.match_score} − ${fmt(adj)} for age` : `Ranked ${fmt(ranking.ranking_score)} · no age adjustment`;
}
const fmt = (n) => String(Math.round(Number(n) * 10) / 10);

/** Where else the same job was found (cross-source duplicates are merged into one feed item). */
export function foundOnText(discovery) {
  const list = discovery?.found_on || [];
  if (list.length < 2) return null;
  return `Also listed on ${list.length - 1} other board${list.length > 2 ? 's' : ''}`;
}
