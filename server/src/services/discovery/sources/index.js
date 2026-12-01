import jobPosting from './jobPosting.js';
import linkedinSearch from './linkedinSearch.js';
import teamPage from './teamPage.js';
import blog from './blog.js';
import github from './github.js';
import webSearch from './webSearch.js';
import emailSearch from './emailSearch.js';

/**
 * Discovery source registry. A source is { type, label, needsSearch?, discover({ job, company, options }) → { candidates, notes, partial? } }.
 * Candidate: { full_name, designation?, department?, location?, linkedin_url?, email?, email_status?, github_username?, notes?,
 *              verification_status, confidence?, source: { type (contact_sources.source_type), url, evidence, fields } }.
 * To add a provider, create a module here and register it (and add its key to DISCOVERY_SOURCE_KEYS in schemas/contacts.js).
 */
export const DISCOVERY_SOURCES = Object.fromEntries([jobPosting, linkedinSearch, teamPage, blog, github, webSearch, emailSearch].map((s) => [s.type, s]));
