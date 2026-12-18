/**
 * Deployment settings for running behind Cloudflare Tunnel + Cloudflare Access.
 *
 * - ALLOWED_HOSTS: extra Host names the API answers to (the tunnel hostname). Local names are always allowed.
 * - CF_ACCESS_TEAM_DOMAIN: the Zero Trust team domain, e.g. "myteam.cloudflareaccess.com". Signing keys are fetched
 *   only from https://<team domain>/cdn-cgi/access/certs, so only *.cloudflareaccess.com is accepted.
 * - CF_ACCESS_AUD: the Application Audience (AUD) tag of the API's Access application (64 hex chars). Several may be
 *   given, comma-separated, e.g. while replacing the Access application.
 *
 * - PROXY_SHARED_SECRET: a strong random secret shared ONLY between the Pages Function (Pages secret) and this server's
 *   .env. Used with a Cloudflare Quick Tunnel (trycloudflare.com), where Cloudflare Access can't protect the API hostname:
 *   every request must carry it in the X-Proxy-Auth header.
 *
 * Authentication is REQUIRED (the server refuses to start without it) in production, and whenever a non-local host is
 * allowed: Cloudflare Access (CF_ACCESS_*), the proxy secret, or both (then both are checked).
 */
export const LOCAL_HOSTNAMES = Object.freeze(['localhost', '127.0.0.1', '[::1]', '::1']);
export const TEAM_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
export const AUD_RE = /^[0-9a-f]{64}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const list = (v) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/** Parse ALLOWED_HOSTS: bare public hostnames only (no scheme, port, path, wildcard or IP). Throws on anything else. */
export function parseAllowedHosts(value) {
  const hosts = list(value);
  for (const h of hosts) {
    if (!HOSTNAME_RE.test(h)) throw new Error(`ALLOWED_HOSTS: "${h}" is not a bare hostname (e.g. api.example.com — no scheme, port, path or wildcard)`);
    if (LOCAL_HOSTNAMES.includes(h)) throw new Error(`ALLOWED_HOSTS: "${h}" is always allowed; list only the public tunnel hostname`);
  }
  return [...new Set(hosts)];
}

/** Parse the Access settings; returns null when neither is set. Throws when only one is set or a value is malformed. */
export function parseAccessConfig({ teamDomain, aud }) {
  const domain = String(teamDomain ?? '').trim().toLowerCase();
  const auds = list(aud);
  if (!domain && !auds.length) return null;
  if (!domain || !auds.length) throw new Error('CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD must be set together');
  if (!TEAM_DOMAIN_RE.test(domain)) throw new Error('CF_ACCESS_TEAM_DOMAIN must be your team domain, e.g. myteam.cloudflareaccess.com (no https://, no path)');
  for (const a of auds) if (!AUD_RE.test(a)) throw new Error('CF_ACCESS_AUD must be the 64-character Application Audience (AUD) tag of the API Access application');
  return Object.freeze({ teamDomain: domain, audiences: Object.freeze([...new Set(auds)]) });
}

/** Authentication must be enforced in production and whenever the API answers to a non-local host. */
export const accessRequired = ({ production, allowedHosts }) => !!production || allowedHosts.length > 0;

export const PROXY_AUTH_HEADER = 'x-proxy-auth';
const SECRET_RE = /^[A-Za-z0-9_-]{43,256}$/;

/**
 * Parse PROXY_SHARED_SECRET; null when unset. Must be at least 32 random bytes, base64url or hex encoded
 * (43+ characters of A–Z a–z 0–9 _ -) with no obvious repetition. Throws otherwise.
 */
export function parseProxySecret(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!SECRET_RE.test(s) || new Set(s).size < 12) {
    throw new Error('PROXY_SHARED_SECRET must be at least 32 random bytes, e.g. node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"');
  }
  return s;
}
