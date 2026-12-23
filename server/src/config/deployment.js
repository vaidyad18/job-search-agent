/**
 * Deployment settings for running behind a proxy: the Vercel Function in front of AWS EC2 (docs/DEPLOYMENT.md), or a
 * Cloudflare Tunnel (docs/DEPLOYMENT_LAPTOP.md).
 *
 * The user's own sign-in (APP_PASSWORD_HASH + SESSION_SECRET, see auth/ and middleware/sessionAuth.js) is always
 * required when the API is exposed. On top of it, the backend must only accept requests from the Pages Function:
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
 * In production, and whenever a non-local host is allowed, the server refuses to start without the sign-in settings AND
 * a proxy credential: the proxy secret, Cloudflare Access (CF_ACCESS_*, optional/future), or both (then both are checked).
 */
export const LOCAL_HOSTNAMES = Object.freeze(['localhost', '127.0.0.1', '[::1]', '::1']);
export const TEAM_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
export const AUD_RE = /^[0-9a-f]{64}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * R1.4: a server reached by its public IPv4 address (an EC2 Elastic IP with an IP-address certificate) has that address
 * as its Host. Only public unicast addresses: private, loopback, link-local, shared (CGNAT), multicast and reserved
 * ranges are refused, so a misconfiguration can't open the API to an internal address.
 */
export function isPublicIPv4(h) {
  if (!IPV4_RE.test(h)) return false;
  const [a, b] = h.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // shared address space (CGNAT)
  if (a === 169 && b === 254) return false; // link-local (incl. the EC2 metadata service)
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false; // 192.0.0.0/24 and the 192.0.2.0/24 documentation range
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return false; // benchmarking, documentation
  if (a === 203 && b === 0) return false; // 203.0.113.0/24 documentation
  return true;
}

const list = (v) =>
  String(v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/** Parse ALLOWED_HOSTS: bare public hostnames or public IPv4 addresses (no scheme, port, path, wildcard, IPv6 or private
 * address). Throws on anything else. */
export function parseAllowedHosts(value) {
  const hosts = list(value);
  for (const h of hosts) {
    if (!HOSTNAME_RE.test(h) && !isPublicIPv4(h)) throw new Error(`ALLOWED_HOSTS: "${h}" is not a bare hostname or public IPv4 address (e.g. api.example.com or the EC2 Elastic IP — no scheme, port, path or wildcard)`);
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
/** Set by the Pages Function (visitor IP); honoured only together with a valid X-Proxy-Auth. */
export const PROXY_CLIENT_IP_HEADER = 'x-proxy-client-ip';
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

/**
 * Parse SESSION_SECRET (signs session cookies and CSRF tokens); null when unset. Same strength rule as the proxy secret,
 * and it must be a different value.
 */
export function parseSessionSecret(value, proxySecret) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!SECRET_RE.test(s) || new Set(s).size < 12) {
    throw new Error('SESSION_SECRET must be at least 32 random bytes. Generate it with: npm run auth:secret -w server');
  }
  if (proxySecret && s === proxySecret) throw new Error('SESSION_SECRET must be different from PROXY_SHARED_SECRET');
  return s;
}
