import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { AppError } from './errors.js';

/**
 * The one place that turns a hostname into an address the app may connect to, and connects to it.
 *
 * DNS-rebinding safety: a hostname is resolved ONCE per request, every returned address must be public, and the
 * socket is opened to exactly one of those checked addresses. Nothing in the request path resolves the name again,
 * so a DNS answer that changes between "check" and "connect" cannot redirect the connection. The original hostname
 * is kept for the Host header, TLS SNI and certificate verification (which is never disabled).
 *
 * Used by the static fetch path (utils/http.js) and the headless-browser path (egress proxy and top-level documents).
 */

// ---- address policy ---------------------------------------------------------------------------------------------
// IPv4 rules also match the IPv4-mapped IPv6 forms (::ffff:a.b.c.d, ::ffff:7f00:1, …); Node's BlockList applies them.
const BLOCKED = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
])
  BLOCKED.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 96], // unspecified, loopback (::1) and IPv4-compatible (::a.b.c.d)
  ['64:ff9b::', 96], // NAT64 (can reach private IPv4 through a translator)
  ['64:ff9b:1::', 48],
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['fc00::', 7], // unique local
  ['fec0::', 10], // site-local (deprecated)
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
])
  BLOCKED.addSubnet(a, p, 'ipv6');
// Checked only for IPv6 inputs: adding this range to BLOCKED would also match every IPv4 address.
const MAPPED = new net.BlockList();
MAPPED.addSubnet('::ffff:0:0', 96, 'ipv6');

/** True only for a syntactically valid IPv4/IPv6 address outside every private, local and special-use range. */
export function isPublicAddress(ip) {
  const family = net.isIP(String(ip));
  if (family === 4) return !BLOCKED.check(ip, 'ipv4');
  if (family === 6) return !MAPPED.check(ip, 'ipv6') && !BLOCKED.check(ip, 'ipv6');
  return false;
}

// ---- test doubles ---------------------------------------------------------------------------------------------------
const defaultResolve = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);
const defaultConnect = (opts) => net.connect(opts);
let resolveHost = defaultResolve;
let connectSocket = defaultConnect;
let testCa = null;
/** Tests: DNS answers, where sockets go, and an extra trusted CA. Pass null to restore the default. */
export function __setNetGuardDoubles({ resolve, connect, ca } = {}) {
  if (resolve !== undefined) resolveHost = resolve ?? defaultResolve;
  if (connect !== undefined) connectSocket = connect ?? defaultConnect;
  if (ca !== undefined) testCa = ca;
}

// ---- resolution -----------------------------------------------------------------------------------------------------
const privateError = () => new AppError(400, 'URLs pointing to local or private networks are not allowed', { code: 'INVALID_URL' });
const bareHost = (hostname) =>
  String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
export const isLocalhostName = (hostname) => {
  const h = bareHost(hostname);
  return h === 'localhost' || h.endsWith('.localhost');
};

/**
 * Resolve a hostname (or take an IP literal) ONCE and return one address to connect to. Every answer must be public:
 * a mixed public/private answer is refused as a whole. Callers connect to the returned address only.
 */
export async function resolvePublicAddress(hostname) {
  const host = bareHost(hostname);
  if (!host || isLocalhostName(host)) throw privateError();
  const addrs = net.isIP(host) ? [host] : await Promise.resolve(resolveHost(host)).catch(() => []);
  if (!addrs?.length) throw new AppError(422, `Could not resolve host ${host}`, { code: 'FETCH_FAILED' });
  if (!addrs.every(isPublicAddress)) throw privateError();
  // All answers are checked; connect to one of them. IPv4 first: without Node's parallel IPv4/IPv6 attempts, an IPv6
  // answer on a host with no working IPv6 route would fail. There is no fallback to a second address.
  return addrs.find((a) => net.isIPv4(a)) ?? addrs[0];
}

// ---- pinned connection ----------------------------------------------------------------------------------------------
export const ALLOWED_PORTS = new Set([80, 443]);
export const portOf = (u) => Number(u.port || (u.protocol === 'https:' ? 443 : 80));

const fail = (reason, message = reason) => Object.assign(new Error(message), { reason });

/**
 * One HTTP(S) request to `address` (already resolved and checked by resolvePublicAddress) for URL `u`.
 * - The socket goes to exactly `address`; no DNS lookup happens here.
 * - Host header, SNI and certificate hostname check use u.hostname. TLS verification is always on; only an extra CA
 *   (tests) can be added, never rejectUnauthorized/checkServerIdentity overrides.
 * - No connection pooling: every request opens its own socket (no agent, `connection: close`), so a socket opened for
 *   one hostname/resolution is never reused for another.
 * - Never follows redirects: a 3xx is returned as-is. Body decompressed and capped at maxBytes.
 * Resolves { status, headers (Node's raw object), body: Buffer, remoteAddress }.
 */
export function pinnedRequest(u, { address, method = 'GET', headers = {}, body, timeoutMs = 15_000, signal, maxBytes = 5 * 1024 * 1024, connect = connectSocket } = {}) {
  if (!['http:', 'https:'].includes(u.protocol)) return Promise.reject(fail('scheme', `scheme ${u.protocol} not allowed`));
  if (!isPublicAddress(address)) return Promise.reject(Object.assign(privateError(), { reason: 'private_address' }));
  const port = portOf(u);
  const secure = u.protocol === 'https:';
  const hostname = bareHost(u.hostname);
  const servername = net.isIP(hostname) ? undefined : hostname; // SNI must be a name, never an IP
  const payload = body == null ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(String(body));

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => {
      if (!settled) {
        settled = true;
        signal?.removeEventListener?.('abort', onAbort);
        fn(v);
      }
    };
    const onAbort = () => req.destroy(signal.reason ?? fail('aborted'));
    const req = (secure ? https : http).request(
      {
        method,
        path: u.pathname + u.search,
        headers: { ...headers, host: u.host, connection: 'close', 'accept-encoding': 'gzip, deflate, br', ...(payload && { 'content-length': payload.length }) },
        // No `agent`: Node then uses this function for the socket (an agent would pool, and agent:false ignores it).
        createConnection: () => {
          const raw = connect({ host: address, port, family: net.isIP(address) });
          if (!secure) return raw;
          return tls.connect({ socket: raw, host: hostname, servername, ALPNProtocols: ['http/1.1'], ...(testCa && { ca: testCa }) });
        },
      },
      (res) => {
        const remoteAddress = res.socket?.remoteAddress;
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        const stream = enc === 'gzip' || enc === 'x-gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
        const chunks = [];
        let size = 0;
        stream.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            stream.destroy();
            done(reject, fail('too_large', 'response too large'));
          } else chunks.push(c);
        });
        stream.on('end', () => done(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), remoteAddress }));
        stream.on('error', (e) => done(reject, e));
        res.on('error', (e) => done(reject, e));
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('timed out'), { name: 'TimeoutError', reason: 'timeout' })));
    req.on('error', (e) => done(reject, e));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    req.end(payload);
  });
}
