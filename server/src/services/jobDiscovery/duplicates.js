import { getDb } from '../../db/connection.js';
import { normalizeCompanyName } from '../../utils/normalize.js';
import { normalizeTitle } from '../matching/scorer.js';
import { LOCATION_ALIASES } from '../matching/vocabulary.js';

/**
 * Cross-source duplicate detection (M5): the same opening listed on two boards (e.g. Greenhouse and Lever) or added
 * by hand from another URL. Exact matches (same normalized URL, same platform posting id) are handled before this by
 * jobService.findDuplicate / jobRepository.findByAts.
 *
 * A posting is treated as an existing job only when ALL of these hold, and only one existing job qualifies:
 *  1. same company (normalized name);
 *  2. same normalized title, level words included ("Senior Backend Engineer" ≠ "Backend Engineer");
 *  3. compatible locations: both stated and one contains the other's places (or both unstated);
 *  4. both have a description and they are near-identical (word-shingle similarity ≥ DESCRIPTION_SIMILARITY);
 *  5. the existing job is not a different posting on the same platform (two Greenhouse ids = two openings), and is not
 *     already linked to another posting of the same board.
 * Anything less certain keeps both jobs: a missed duplicate is visible and harmless; a wrong merge hides an opening.
 */
export const DESCRIPTION_SIMILARITY = 0.8;
const MIN_DESCRIPTION_WORDS = 40;

const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').split(' ').filter(Boolean);
function shingles(text, n = 3) {
  const w = words(text);
  const out = new Set();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}
/** Jaccard similarity of 3-word shingles (0–1). null when either text is too short to judge. */
export function descriptionSimilarity(a, b) {
  if (words(a).length < MIN_DESCRIPTION_WORDS || words(b).length < MIN_DESCRIPTION_WORDS) return null;
  const A = shingles(a);
  const B = shingles(b);
  let inter = 0;
  for (const s of A) if (B.has(s)) inter += 1;
  return inter / (A.size + B.size - inter || 1);
}

const placeTokens = (loc) => {
  const parts = String(loc || '').toLowerCase().split(/[,;/|()]+|\s+-\s+/).map((p) => p.trim()).filter(Boolean);
  const out = new Set();
  for (const p of parts) {
    out.add(p);
    for (const [k, forms] of Object.entries(LOCATION_ALIASES)) if (forms.includes(p) && !['delhi ncr', 'ncr', 'bay area', 'usa', 'united states', 'uk'].includes(k)) out.add(k);
  }
  return out;
};
/** Both unstated, or every place of the shorter one appears in the other ("Bengaluru" ~ "Bengaluru, India"). */
export function locationsCompatible(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const A = placeTokens(a);
  const B = placeTokens(b);
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  return [...small].every((p) => big.has(p));
}

export const dedupeTitle = (t) => normalizeTitle(t, { keepLevel: true });

/**
 * The one existing job this normalized posting duplicates, or null. `source` is the discovery source, `n` the
 * normalized posting. Returns { job_id, similarity }.
 */
export async function findCrossSourceDuplicate(source, n, db = getDb()) {
  if (!n.title || !n.description) return null;
  const company = await db('companies').where({ normalized_name: normalizeCompanyName(source.company_name) }).first('id');
  if (!company) return null;
  const title = dedupeTitle(n.title);
  const candidates = await db('jobs').where({ company_id: company.id }).select('id', 'title', 'location', 'description', 'source_type', 'ats_job_id');
  const hits = [];
  for (const c of candidates) {
    if (dedupeTitle(c.title) !== title) continue;
    if (!locationsCompatible(c.location, n.location)) continue;
    if (c.source_type === source.platform && c.ats_job_id && c.ats_job_id !== String(n.ats_job_id)) continue; // two openings
    const sameBoard = await db('job_source_postings').where({ job_id: c.id, source_id: source.id }).first('id');
    if (sameBoard) continue; // already one opening of this board
    const sim = descriptionSimilarity(c.description, n.description);
    if (sim == null || sim < DESCRIPTION_SIMILARITY) continue;
    hits.push({ job_id: c.id, similarity: Math.round(sim * 100) / 100 });
  }
  return hits.length === 1 ? hits[0] : null; // several look-alikes: uncertain, keep them apart
}
