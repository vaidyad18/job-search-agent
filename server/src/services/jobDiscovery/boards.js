import * as greenhouse from '../../integrations/ats/greenhouse.js';
import * as lever from '../../integrations/ats/lever.js';
import * as ashby from '../../integrations/ats/ashby.js';
import { badRequest } from '../../utils/errors.js';

/**
 * Public job boards that discovery can follow. Only the platform, the board identifier and the region are kept; the
 * request URL is always built here from a fixed API host (see each adapter's API_HOSTS), never taken from user input,
 * so a source cannot point discovery at any other host (SSRF). Redirects are limited to the same API hosts (fetchJson
 * allowedHosts) and every host is still checked to resolve to a public address (utils/http.js).
 */
export const PLATFORMS = ['greenhouse', 'lever', 'ashby'];

const TOKEN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9_])?$/;

const DEFS = {
  greenhouse: {
    label: 'Greenhouse',
    example: 'https://boards.greenhouse.io/acme or "acme"',
    // Board pages and the board API. The token is the first path segment (or ?for= on embedded boards).
    hosts: { 'boards.greenhouse.io': '', 'job-boards.greenhouse.io': '', 'boards-api.greenhouse.io': '' },
    tokenFromUrl(u) {
      if (u.hostname === 'boards-api.greenhouse.io') return u.pathname.match(/^\/v1\/boards\/([^/]+)/)?.[1] || null;
      const seg = u.pathname.split('/').filter(Boolean)[0];
      if (seg === 'embed') return u.searchParams.get('for');
      return seg || null;
    },
    publicUrl: ({ board_token }) => `https://job-boards.greenhouse.io/${encodeURIComponent(board_token)}`,
    list: ({ board_token }, opts) => greenhouse.listJobs({ board: board_token }, opts),
    normalize: (job, { board_token }) => greenhouse.normalize(job, { board: board_token }),
  },
  lever: {
    label: 'Lever',
    example: 'https://jobs.lever.co/acme or "acme"',
    hosts: { 'jobs.lever.co': '', 'jobs.eu.lever.co': 'eu' },
    tokenFromUrl: (u) => u.pathname.split('/').filter(Boolean)[0] || null,
    publicUrl: ({ board_token, region }) => `https://jobs.${region === 'eu' ? 'eu.' : ''}lever.co/${encodeURIComponent(board_token)}`,
    list: ({ board_token, region }, opts) => lever.listJobs({ company: board_token, eu: region === 'eu' }, opts),
    normalize: (job, { board_token }) => lever.normalize(job, { company: board_token }),
  },
  ashby: {
    label: 'Ashby',
    example: 'https://jobs.ashbyhq.com/acme or "acme"',
    hosts: { 'jobs.ashbyhq.com': '' },
    tokenFromUrl: (u) => u.pathname.split('/').filter(Boolean)[0] || null,
    publicUrl: ({ board_token }) => `https://jobs.ashbyhq.com/${encodeURIComponent(board_token)}`,
    list: ({ board_token }, opts) => ashby.listJobs({ org: board_token }, opts),
    normalize: (job, { board_token }) => ashby.normalize(job, { org: board_token }),
  },
};

export const platformLabel = (p) => DEFS[p]?.label || p;
export const boardPublicUrl = (source) => DEFS[source.platform]?.publicUrl(source) || null;

/**
 * Board identifier or public board URL → { platform, board_token, region }. Throws 400 INVALID_BOARD.
 * URLs must be http(s) on one of the platform's own hosts, with no credentials or port.
 */
export function parseBoard(platform, input) {
  const def = DEFS[platform];
  if (!def) throw badRequest(`Unsupported platform. Use one of: ${PLATFORMS.join(', ')}`, { code: 'INVALID_BOARD' });
  const raw = String(input ?? '').trim();
  const fail = (why) => badRequest(`${why} Expected a ${def.label} board identifier or URL, e.g. ${def.example}.`, { code: 'INVALID_BOARD' });
  if (!raw) throw fail('Board is required.');
  if (raw.length > 500) throw fail('Board is too long.');

  let token = raw;
  let region = '';
  if (/[/:.]/.test(raw) && !TOKEN_RE.test(raw)) {
    let u;
    try {
      u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      throw fail('That is not a valid URL.');
    }
    if (!['https:', 'http:'].includes(u.protocol)) throw fail('Only http(s) board URLs are accepted.');
    if (u.username || u.password || u.port) throw fail('Board URLs cannot contain credentials or a port.');
    const host = u.hostname.toLowerCase();
    if (!Object.hasOwn(def.hosts, host)) throw fail(`${host} is not a ${def.label} job board host.`);
    region = def.hosts[host];
    token = def.tokenFromUrl(u);
    try {
      token = token ? decodeURIComponent(token) : token;
    } catch {
      throw fail('The board identifier in that URL is not valid.');
    }
  }
  if (!token || !TOKEN_RE.test(token) || token.includes('..')) throw fail('The board identifier may contain only letters, digits, ".", "_" and "-".');
  return { platform, board_token: token, region };
}

/** Fetch a board's raw postings. null = the board does not exist (HTTP 404). Throws on any other failure. */
export function listBoardJobs(source, opts = {}) {
  const def = DEFS[source.platform];
  if (!def) throw new Error(`Unsupported platform ${source.platform}`);
  return def.list(source, { timeoutMs: 20_000, maxBytes: 12 * 1024 * 1024, ...opts });
}

/** One raw posting → normalized job fields (or null if it has no id). Never throws on odd shapes. */
export function normalizePosting(source, posting) {
  if (!posting || typeof posting !== 'object' || posting.id === undefined || posting.id === null || posting.id === '') return null;
  try {
    return DEFS[source.platform].normalize(posting, source);
  } catch {
    return null;
  }
}
