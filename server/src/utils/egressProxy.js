import http from 'node:http';
import net from 'node:net';
import { ALLOWED_PORTS, pinnedRequest, portOf, resolvePublicAddress } from './netGuard.js';

/**
 * Loopback-only forward proxy that the headless browser is forced to use for ALL of its traffic.
 *
 * Why: Chromium resolves DNS itself, so checking a URL before handing it to the browser is not enough (a host can
 * resolve to a public IP for the check and to 127.0.0.1 a moment later — DNS rebinding). Every connection the browser
 * makes goes through here: the hostname is resolved once with the app's resolver, private/loopback/link-local
 * addresses are refused, and the socket is opened to exactly the address that was checked.
 *
 * Only ports 80/443 are allowed. Byte and connection budgets stop a page from streaming without end.
 * `allowHost(host)` lets the caller refuse hosts it has not approved. The browser follows redirects of subresources
 * by itself, without asking the page's request handler, so a redirect to a host nobody approved stops here, before
 * any connection to that host is opened.
 */
export { portOf };
export const isAllowedPort = (port) => ALLOWED_PORTS.has(port);

export async function startEgressProxy({ connect = (opts) => net.connect(opts), maxBytes = 30 * 1024 * 1024, maxConnections = 64, onBlocked = () => {}, allowHost = () => true } = {}) {
  let bytes = 0;
  let open = 0;
  const sockets = new Set();
  const track = (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    return s;
  };
  const budget = (chunk) => {
    bytes += chunk.length;
    return bytes <= maxBytes;
  };
  const refuse = (reason, host) => onBlocked({ reason, host });

  async function target(host, port) {
    if (!ALLOWED_PORTS.has(port)) throw Object.assign(new Error(`port ${port} not allowed`), { reason: 'port' });
    if (open >= maxConnections) throw Object.assign(new Error('too many connections'), { reason: 'limit' });
    if (!allowHost(String(host).toLowerCase())) throw Object.assign(new Error(`host ${host} not approved`), { reason: 'host_not_approved' });
    try {
      return await resolvePublicAddress(host);
    } catch (err) {
      throw Object.assign(new Error(err.message), { reason: err.code === 'INVALID_URL' ? 'private_address' : 'dns' });
    }
  }

  function pipeCounted(from, to) {
    from.on('data', (chunk) => {
      if (!budget(chunk)) {
        refuse('byte_budget');
        from.destroy();
        to.destroy();
        return;
      }
      if (!to.write(chunk)) from.pause();
    });
    to.on('drain', () => from.resume());
    from.on('end', () => to.end());
  }

  const server = http.createServer();

  // HTTPS (and any TLS) — the browser sends CONNECT host:port, then does TLS end-to-end (SNI/certificates unchanged).
  server.on('connect', async (req, client, head) => {
    track(client);
    client.on('error', () => {});
    const m = String(req.url).match(/^\[?([^\]]+?)\]?:(\d+)$/);
    if (!m) return client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    const [, host, portStr] = m;
    let ip;
    try {
      ip = await target(host, Number(portStr));
    } catch (err) {
      refuse(err.reason, host);
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    open++;
    const upstream = track(connect({ host: ip, port: Number(portStr), servername: host }));
    upstream.on('close', () => open--);
    upstream.on('error', () => client.destroy());
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      pipeCounted(upstream, client);
      pipeCounted(client, upstream);
    });
  });

  // Plain http:// requests arrive with an absolute URL.
  server.on('request', async (req, res) => {
    let u;
    try {
      u = new URL(req.url);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (u.protocol !== 'http:') return res.writeHead(400).end();
    let ip;
    try {
      ip = await target(u.hostname, Number(u.port || 80));
    } catch (err) {
      refuse(err.reason, u.hostname);
      return res.writeHead(403).end();
    }
    open++;
    const headers = { ...req.headers, host: u.host };
    delete headers['proxy-connection'];
    const up = http.request({ host: ip, port: Number(u.port || 80), method: req.method, path: u.pathname + u.search, headers, createConnection: (o) => connect({ ...o, host: ip }) }, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.headers);
      pipeCounted(upRes, res);
    });
    up.on('close', () => open--);
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  server.on('clientError', (_e, socket) => socket.destroy());

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    stats: () => ({ bytes, open }),
    resetBudget: () => {
      bytes = 0;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * One guarded GET with NO redirect following, for the browser's top-level navigations: resolved once, every answer
 * public, connected to that address (netGuard.pinnedRequest). A 3xx is returned as { redirect } so the caller can
 * validate the destination before anything is sent to it. Resolves { status, headers, body: Buffer, redirect? }.
 */
export async function guardedGet(rawUrl, { headers = {}, connect, timeoutMs = 15_000, maxBytes = 5 * 1024 * 1024 } = {}) {
  const u = new URL(rawUrl);
  if (!['http:', 'https:'].includes(u.protocol)) throw Object.assign(new Error(`scheme ${u.protocol} not allowed`), { reason: 'scheme' });
  const port = portOf(u);
  if (!isAllowedPort(port)) throw Object.assign(new Error(`port ${port} not allowed`), { reason: 'port' });
  const address = await resolvePublicAddress(u.hostname); // INVALID_URL for private/loopback/link-local/metadata/mixed answers
  const res = await pinnedRequest(u, { address, headers, timeoutMs, maxBytes, ...(connect && { connect }) });
  if (REDIRECT_STATUSES.has(res.status) && res.headers.location) {
    let redirect;
    try {
      redirect = new URL(res.headers.location, u).href;
    } catch {
      throw Object.assign(new Error('invalid redirect location'), { reason: 'bad_redirect' });
    }
    return { ...res, body: Buffer.alloc(0), redirect };
  }
  return res;
}
