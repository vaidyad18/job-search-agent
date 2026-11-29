import jobPosting from './jobPosting.js';
import teamPage from './teamPage.js';
import github from './github.js';

/**
 * Discovery source registry. A source is { type, label, discover({ job, company }) → { candidates, notes } }.
 * Candidates: { full_name, designation?, department?, linkedin_url?, email?, github_username?, notes?,
 *               verification_status, source: { type, url, evidence, fields } }.
 * To add a source, create a module here and register it.
 */
export const DISCOVERY_SOURCES = Object.fromEntries([jobPosting, teamPage, github].map((s) => [s.type, s]));
