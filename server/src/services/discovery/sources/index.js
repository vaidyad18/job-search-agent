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
 *              synthetic_name?, confidence?, source: { type (contact_sources.source_type), origin?, url, evidence, fields } }.
 * Sources don't decide trust: services/contacts/trust.js derives it from the source's origin (a "company_controlled"
 * claim is only accepted for the job posting or a page on the company's domain). `synthetic_name` marks a label the
 * app wrote (e.g. "Acme hiring inbox"), which is recorded as inferred, not observed.
 * To add a provider, create a module here and register it (and add its key to DISCOVERY_SOURCE_KEYS in schemas/contacts.js).
 */
export const DISCOVERY_SOURCES = Object.fromEntries([jobPosting, linkedinSearch, teamPage, blog, github, webSearch, emailSearch].map((s) => [s.type, s]));
