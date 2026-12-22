import { scoreJob, containsPhrase } from '../matching/scorer.js';

/**
 * Discovery's keep-or-skip decision, on top of the relevance scorer (services/matching/scorer.js).
 *
 * By default nothing is skipped for a mismatch: title, location, work mode and employment type are soft signals that
 * lower the score, so a possibly useful job still reaches the feed (with its mismatches listed). A posting is skipped
 * only when (a) it explicitly contradicts a preference the user marked as required (prefs.strict), or (b) its score is
 * below the user's minimum score (0 by default, so never). A detail the posting does not state is never a mismatch.
 * Returns { matched, reasons, unknown, mismatch, match } where `match` is the full scoring result.
 */
export function matchJob(job, prefs = {}) {
  const match = scoreJob(job, prefs);
  const min = prefs.min_score || 0;
  let mismatch = match.gate;
  if (!mismatch && min > 0 && match.score != null && match.score < min) mismatch = `Relevance ${match.score} is below your minimum of ${min}`;
  const reasons = match.score == null && !match.reasons.length ? ['No discovery preferences set: every job is included'] : [...match.reasons];
  const unknown = match.gaps.map((g) => g.replace(/ not (stated|listed in the posting)$/, '').toLowerCase()); // "Work mode not stated" → "work mode"
  if (unknown.length) reasons.push(`Not stated in the posting: ${unknown.join(', ')}`);
  return { matched: !mismatch, reasons, unknown, mismatch, match };
}

export { containsPhrase };
