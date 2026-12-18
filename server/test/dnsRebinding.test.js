import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { __setHttpTestDoubles, fetchPage, fetchJson, requestJson } from '../src/utils/http.js';
import { isPublicAddress, resolvePublicAddress } from '../src/utils/netGuard.js';
import { guardedGet, startEgressProxy } from '../src/utils/egressProxy.js';

/**
 * DNS-rebinding regression tests for the static fetch path (and the browser path's server-side fetches).
 *
 * Everything is local and controlled:
 * - DNS: a scripted resolver. Each hostname has a sequence of answers; every lookup takes the next one (the last
 *   answer repeats). That is exactly what a rebinding DNS server does: public for the check, private afterwards.
 * - Sockets: a connect() double records the address every connection is opened to, and routes it to a local server
 *   that stands for that address. The "private" server must never see a connection.
 * - TLS: a local HTTPS server with a throwaway test certificate (SANs: spa.test, *.spa.test, …), trusted as an extra CA
 *   only; hostname verification stays on.
 */

const PUB1 = '93.184.216.34';
const PUB2 = '93.184.216.35';
const PUB6 = '2606:2800:220:1:248:1893:25c8:1946';
const PRIV = '10.0.0.7';
const LOOP6 = '::1';
const CERT = fs.readFileSync(new URL('./fixtures/browser/test-only-cert.pem', import.meta.url));
const KEY = fs.readFileSync(new URL('./fixtures/browser/test-only-key.pem', import.meta.url));

const servers = {}; // name → { server, port, requests: [], connections: 0 }
let addressToServer; // which local server stands for which IP
let connects; // every connection the code under test opened: { host, port, family }
let dnsAnswers; // host → [answer, answer, …]
let dnsCalls; // host → number of lookups

const record = (name) => (req, res) => {
  servers[name].requests.push({ host: req.headers.host, url: req.url, connection: req.headers.connection, sni: req.socket.servername, headers: req.headers });
  if (req.url === '/big') return res.end(Buffer.alloc(4 * 1024 * 1024, 'a'));
  if (req.url === '/hang') return; // never answers
  const m = req.url.match(/^\/redirect\?to=(.+)$/);
  if (m) return res.writeHead(302, { location: decodeURIComponent(m[1]) }).end();
  res.writeHead(200, { 'content-type': req.url.endsWith('.json') ? 'application/json' : 'text/html' }).end(req.url.endsWith('.json') ? JSON.stringify({ from: name }) : `<p>served by ${name}</p>`);
};

async function listen(name, server) {
  servers[name] = { server, port: 0, requests: [], connections: 0 };
  server.on('connection', () => servers[name].connections++);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers[name].port = server.address().port;
}

beforeAll(async () => {
  await listen('public1', http.createServer(record('public1')));
  await listen('public2', http.createServer(record('public2')));
  await listen('public6', http.createServer(record('public6')));
  await listen('private', http.createServer(record('private')));
  await listen('tls', https.createServer({ key: KEY, cert: CERT }, record('tls')));
});
afterAll(async () => {
  for (const { server } of Object.values(servers)) {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

const resolve = async (host) => {
  dnsCalls[host] = (dnsCalls[host] || 0) + 1;
  const seq = dnsAnswers[host];
  if (!seq) return [];
  return seq[Math.min(dnsCalls[host] - 1, seq.length - 1)];
};
const connect = ({ host, port, family }) => {
  connects.push({ host, port, family });
  const name = port === 443 ? 'tls' : addressToServer[host];
  if (!name) {
    const s = new net.Socket();
    process.nextTick(() => s.destroy(new Error(`test: no server for ${host}`)));
    return s;
  }
  return net.connect({ host: '127.0.0.1', port: servers[name].port });
};

beforeEach(() => {
  for (const s of Object.values(servers)) {
    s.requests = [];
    s.connections = 0;
  }
  connects = [];
  dnsCalls = {};
  dnsAnswers = {};
  addressToServer = { [PUB1]: 'public1', [PUB2]: 'public2', [PUB6]: 'public6', [PRIV]: 'private', '127.0.0.1': 'private', [LOOP6]: 'private' };
  // The real pinned transport (no fetch double), controlled DNS and sockets, test CA trusted in addition.
  __setHttpTestDoubles({ fetch: null, resolve, connect, ca: CERT });
});

const settle = (p) =>
  p.then(
    (v) => ({ ok: true, v }),
    (e) => ({ ok: false, e })
  );

describe('static fetch: resolve once, validate every answer, pin the connection', () => {
  it('DNS answers public for the check and private afterwards: the request still connects only to the checked public IP', async () => {
    dnsAnswers['rebind.test'] = [[PUB1], [PRIV]];
    const data = await fetchJson('http://rebind.test/job.json');
    expect(data).toEqual({ from: 'public1' });
    expect(dnsCalls['rebind.test']).toBe(1); // one lookup for the request; nothing re-resolves at connect time
    expect(connects.map((c) => c.host)).toEqual([PUB1]);
    expect(servers.private.connections).toBe(0);
    expect(servers.public1.requests[0]).toMatchObject({ host: 'rebind.test', url: '/job.json' }); // Host header keeps the name
  });

  it('same for a page fetch with robots.txt: each request has its own single lookup, and none connects to the private answer', async () => {
    // lookup 1 (page) → public; lookup 2 (robots.txt) → private, so robots.txt is refused (treated as absent);
    // the page request stays pinned to its own checked answer.
    dnsAnswers['rebind.test'] = [[PUB1], [PRIV]];
    const page = await fetchPage('http://rebind.test/careers/1');
    expect(page.body).toContain('served by public1');
    expect(dnsCalls['rebind.test']).toBe(2);
    expect(connects.map((c) => c.host)).toEqual([PUB1]);
    expect(servers.private.connections).toBe(0);
  });

  it('refuses mixed public/private DNS answers as a whole, without connecting', async () => {
    const mixed = {
      'mixed4.test': [PUB1, PRIV],
      'mixed-loop.test': [PUB1, '127.0.0.1'],
      'mixed6.test': [PUB6, LOOP6],
      'mapped.test': [PUB1, '::ffff:127.0.0.1'],
      'mapped-hex.test': [PUB1, '::ffff:7f00:1'],
      'nat64.test': [PUB6, '64:ff9b::a00:7'],
      'ula.test': [PUB6, 'fd00::1'],
      'meta.test': [PUB1, '169.254.169.254'],
    };
    for (const [host, answer] of Object.entries(mixed)) {
      dnsAnswers[host] = [answer];
      const r = await settle(fetchJson(`http://${host}/x.json`));
      expect(r.ok, host).toBe(false);
      expect(r.e.code, host).toBe('INVALID_URL');
    }
    expect(connects).toEqual([]);
  });

  it('pins IPv4 and IPv6 answers and literals, with the right address family', async () => {
    dnsAnswers['v4.test'] = [[PUB1]];
    dnsAnswers['v6.test'] = [[PUB6]];
    expect(await fetchJson('http://v4.test/a.json')).toEqual({ from: 'public1' });
    expect(await fetchJson('http://v6.test/b.json')).toEqual({ from: 'public6' });
    expect(await fetchJson(`http://[${PUB6}]/c.json`)).toEqual({ from: 'public6' }); // literal: no DNS
    expect(await fetchJson(`http://${PUB1}/d.json`)).toEqual({ from: 'public1' });
    expect(connects).toEqual([
      { host: PUB1, port: 80, family: 4 },
      { host: PUB6, port: 80, family: 6 },
      { host: PUB6, port: 80, family: 6 },
      { host: PUB1, port: 80, family: 4 },
    ]);
    expect(servers.public6.requests.map((r) => r.host)).toEqual(['v6.test', `[${PUB6}]`]);
    expect(Object.keys(dnsCalls)).toEqual(['v4.test', 'v6.test']);

    // Dual-stack answers (all public): one checked address is used, IPv4 preferred.
    dnsAnswers['dual.test'] = [[PUB6, PUB1]];
    expect(await fetchJson('http://dual.test/e.json')).toEqual({ from: 'public1' });
    expect(connects.pop()).toEqual({ host: PUB1, port: 80, family: 4 });

    for (const literal of [`[${LOOP6}]`, '[fd00::1]', '[fe80::1]', '[::ffff:10.0.0.7]', '[::]', '127.0.0.1', '0.0.0.0', '169.254.169.254']) {
      const r = await settle(fetchJson(`http://${literal}/x.json`));
      expect(r.ok, literal).toBe(false);
      expect(r.e.code, literal).toBe('INVALID_URL');
    }
    expect(connects.length).toBe(4);
  });

  it('HTTPS keeps SNI and certificate hostname verification on the original name', async () => {
    dnsAnswers['spa.test'] = [[PUB1], [PRIV]];
    expect((await fetchPage('https://spa.test/secure')).body).toContain('served by tls');
    expect(servers.tls.requests.at(-1)).toMatchObject({ host: 'spa.test', url: '/secure', sni: 'spa.test' });
    expect(connects.every((c) => c.host === PUB1)).toBe(true);

    // A name the certificate does not cover fails verification (the pinned IP does not weaken it).
    dnsAnswers['wrong-name.test'] = [[PUB1]];
    const wrong = await settle(fetchJson('https://wrong-name.test/x.json'));
    expect(wrong.ok).toBe(false);
    expect(String(wrong.e.message)).toMatch(/altnames|ERR_TLS_CERT_ALTNAME_INVALID|does not match/i);

    // An IP literal is verified against the IP (no SNI is sent); the test cert has no IP SAN, so it fails.
    const ipLit = await settle(fetchJson(`https://${PUB1}/x.json`));
    expect(ipLit.ok).toBe(false);
    expect(String(ipLit.e.message)).toMatch(/IP|altnames|ERR_TLS_CERT_ALTNAME_INVALID/i);

    // Without the extra CA the self-signed test certificate is rejected: verification is never switched off.
    __setHttpTestDoubles({ ca: null });
    dnsAnswers['x.spa.test'] = [[PUB1]]; // covered by the *.spa.test SAN, so only the trust check can fail
    const untrusted = await settle(fetchJson('https://x.spa.test/x.json'));
    expect(untrusted.ok).toBe(false);
    expect(String(untrusted.e.message)).toMatch(/self[- ]signed|certificate/i);
    // Only the page itself was served: robots.txt's own lookup got the private answer (refused, never requested), and
    // no request got through a failed handshake.
    expect(servers.tls.requests.map((r) => r.url)).toEqual(['/secure']);
  });

  it('redirect destinations are resolved once, validated and pinned independently', async () => {
    dnsAnswers['start.test'] = [[PUB1]];
    dnsAnswers['next.test'] = [[PUB2], [PRIV]]; // rebinding after its own check
    const data = await fetchJson(`http://start.test/redirect?to=${encodeURIComponent('http://next.test/final.json')}`);
    expect(data).toEqual({ from: 'public2' });
    expect(connects.map((c) => c.host)).toEqual([PUB1, PUB2]);
    expect(dnsCalls['next.test']).toBe(1);
    expect(servers.public2.requests[0]).toMatchObject({ host: 'next.test', url: '/final.json' });
    expect(servers.private.connections).toBe(0);

    // A redirect target whose (first) answer is private is refused before any connection to it.
    connects = [];
    dnsAnswers['evil.test'] = [[PRIV]];
    const r = await settle(fetchJson(`http://start.test/redirect?to=${encodeURIComponent('http://evil.test/x.json')}`));
    expect(r.e.code).toBe('INVALID_URL');
    expect(connects.map((c) => c.host)).toEqual([PUB1]);
    expect(servers.private.connections).toBe(0);
  });

  it('never reuses a connection: each request opens its own socket to its own checked address', async () => {
    dnsAnswers['pool.test'] = [[PUB1], [PUB2], [PRIV]];
    expect(await fetchJson('http://pool.test/1.json')).toEqual({ from: 'public1' });
    expect(await fetchJson('http://pool.test/2.json')).toEqual({ from: 'public2' });
    const third = await settle(fetchJson('http://pool.test/3.json')); // the name now points at a private address
    expect(third.e.code).toBe('INVALID_URL');
    expect(connects.map((c) => c.host)).toEqual([PUB1, PUB2]);
    expect([servers.public1.connections, servers.public2.connections, servers.private.connections]).toEqual([1, 1, 0]);
    expect(servers.public1.requests[0].connection).toBe('close');
  });

  it('keeps the timeout, size limit and API-key protections on the pinned transport', async () => {
    dnsAnswers['big.test'] = [[PUB1]];
    const big = await settle(fetchPage('http://big.test/big'));
    expect(big.e).toMatchObject({ code: 'FETCH_FAILED', message: expect.stringMatching(/too large/) });

    dnsAnswers['slow.test'] = [[PUB1]];
    const slow = await settle(fetchPage('http://slow.test/hang', { checkRobots: false, timeoutMs: 300 }));
    expect(slow.e).toMatchObject({ code: 'FETCH_FAILED', message: expect.stringMatching(/timed out/) });

    dnsAnswers['api.test'] = [[PUB1]];
    dnsAnswers['other.test'] = [[PUB2]];
    await requestJson(`http://api.test/redirect?to=${encodeURIComponent('http://other.test/r.json')}`, { headers: { 'X-API-KEY': 'k-123' } });
    expect(servers.public1.requests.at(-1).headers['x-api-key']).toBe('k-123'); // same origin: sent
    expect(servers.public2.requests).toHaveLength(1); // the cross-origin hop arrived, pinned to its own address…
    expect(servers.public2.requests[0].headers['x-api-key']).toBeUndefined(); // …without the key
  });

  it('isPublicAddress covers IPv4, IPv6 and their special forms', () => {
    for (const ip of [PUB1, '8.8.8.8', '1.1.1.1', PUB6, '2a00:1450:4001:80b::200e']) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of ['10.1.1.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '0.0.0.0', '100.64.0.1', '169.254.169.254', '224.0.0.1', '255.255.255.255', '198.18.0.1', '::', '::1', '::127.0.0.1', '::ffff:8.8.8.8', '::ffff:10.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '64:ff9b::a00:1', 'fd12::1', 'fc00::1', 'fe80::1', 'fec0::1', 'ff02::1', '2001:db8::1', '2002:a00:1::1', '2001:0:4136:e378::1', 'not-an-ip', ''])
      expect(isPublicAddress(ip), ip).toBe(false);
  });
});

describe('browser path: server-side fetches and the egress proxy are pinned the same way', () => {
  it('guardedGet (top-level documents) resolves once and connects only to the checked address', async () => {
    dnsAnswers['doc.test'] = [[PUB1], [PRIV]];
    const res = await guardedGet('http://doc.test/page', { connect });
    expect(res.body.toString()).toContain('served by public1');
    expect(dnsCalls['doc.test']).toBe(1);
    expect(connects.map((c) => c.host)).toEqual([PUB1]);
    dnsAnswers['docmix.test'] = [[PUB1, PRIV]];
    await expect(guardedGet('http://docmix.test/page', { connect })).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('the egress proxy resolves each connection once and pins it (plain HTTP and CONNECT)', async () => {
    const proxy = await startEgressProxy({ connect });
    try {
      dnsAnswers['px.test'] = [[PUB1], [PRIV]];
      const body = await new Promise((ok, bad) => {
        http
          .get({ host: '127.0.0.1', port: proxy.port, path: 'http://px.test/via-proxy', headers: { host: 'px.test' } }, (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => ok(b));
          })
          .on('error', bad);
      });
      expect(body).toContain('served by public1');
      expect(dnsCalls['px.test']).toBe(1);

      // CONNECT to a name whose only answer is private: refused before any upstream socket is opened.
      dnsAnswers['pxpriv.test'] = [[PRIV]];
      const status = await new Promise((ok) => {
        http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: 'pxpriv.test:443' }).on('connect', (res, socket) => {
          socket.destroy();
          ok(res.statusCode);
        }).end();
      });
      expect(status).toBe(403);
      expect(connects.map((c) => c.host)).toEqual([PUB1]);
      expect(servers.private.connections).toBe(0);
    } finally {
      await proxy.close();
    }
  });

  it('resolvePublicAddress is the single shared check (also used by the proxy and browser hop validation)', async () => {
    dnsAnswers['shared.test'] = [[PUB6]];
    expect(await resolvePublicAddress('shared.test')).toBe(PUB6);
    await expect(resolvePublicAddress('localhost')).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(resolvePublicAddress('nowhere.test')).rejects.toMatchObject({ code: 'FETCH_FAILED' });
  });
});
