/**
 * R1.4: the single deployment on AWS EC2 (Docker Compose: Caddy for HTTPS + the API container, EBS volume at /data)
 * behind the Vercel proxy. Checks the configuration files and the code changes they rely on. The containers themselves
 * were exercised by hand with synthetic data (see the R1.4 report); nothing here touches AWS, Vercel, Gmail or AI.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import supertest from 'supertest';
import crypto from 'node:crypto';
import { parseAllowedHosts, isPublicIPv4 } from '../src/config/deployment.js';
import { refuseAsRoot } from '../src/db/migrationCommands.js';
import { createApp } from '../src/app.js';
import { TEST_AUTH } from './authHelpers.js';

const REPO = path.resolve(import.meta.dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const ELASTIC_IP = '13.232.10.20'; // synthetic public address

describe('R1.4 ALLOWED_HOSTS: the Elastic IP', () => {
  it('accepts a public IPv4 address as well as hostnames', () => {
    expect(parseAllowedHosts(ELASTIC_IP)).toEqual([ELASTIC_IP]);
    expect(parseAllowedHosts(`${ELASTIC_IP}, api.example.com`)).toEqual([ELASTIC_IP, 'api.example.com']);
  });

  it('refuses private, loopback, link-local (metadata), CGNAT, documentation and malformed addresses', () => {
    for (const bad of ['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.10', '127.0.0.2', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.10', '198.51.100.7', '203.0.113.10', '13.232.10', '13.232.10.256', '013.232.10.20', `${ELASTIC_IP}:443`, `https://${ELASTIC_IP}`, '::1', '[2001:db8::1]']) {
      expect(() => parseAllowedHosts(bad), bad).toThrow(/ALLOWED_HOSTS/);
    }
    expect(isPublicIPv4('172.32.0.1')).toBe(true);
    expect(isPublicIPv4('100.128.0.1')).toBe(true);
  });

  it('the host check lets the Elastic IP through to the proxy-secret check and refuses any other address', async () => {
    const secret = crypto.randomBytes(32).toString('base64url');
    const app = createApp({ production: true, allowedHosts: parseAllowedHosts(ELASTIC_IP), access: null, proxySecret: secret, auth: TEST_AUTH, clientOrigin: 'https://job-agent.vercel.app' });
    const ok = await supertest(app).get('/api/health').set('Host', ELASTIC_IP);
    expect(ok.status).toBe(401);
    expect(ok.body.error.code).toBe('PROXY_AUTH_REQUIRED');
    expect((await supertest(app).get('/api/health').set('Host', '13.232.10.21').set('X-Proxy-Auth', secret)).status).toBe(403);
    expect((await supertest(app).get('/api/health').set('Host', `${ELASTIC_IP}.nip.io`).set('X-Proxy-Auth', secret)).status).toBe(403);
  });
});

describe('R1.4 database commands on the server', () => {
  it('refuse to run as root against DATA_DIR (files would become unreadable to the app); fine otherwise', () => {
    expect(refuseAsRoot({ uid: 0, dataPath: '/data' })).toMatch(/docker compose exec -u node app/);
    expect(refuseAsRoot({ uid: 1000, dataPath: '/data' })).toBe(null);
    expect(refuseAsRoot({ uid: 0, dataPath: null })).toBe(null); // local use without DATA_DIR is unchanged
    expect(refuseAsRoot({ uid: undefined, dataPath: '/data' })).toBe(null); // Windows has no uid
  });
});

describe('R1.4 deploy/aws/compose.yaml', () => {
  const c = read('deploy/aws/compose.yaml');
  const service = (name) => c.split(/\n  (?=[a-z]+:\n)/).find((s) => s.startsWith(`${name}:`)) || '';
  const app = service('app');
  const caddy = service('caddy');

  it('the API container publishes no port; only Caddy publishes 443', () => {
    expect(app).not.toMatch(/\n    ports:/);
    expect(caddy).toMatch(/ports:\n      - "443:443"\n/);
    expect(c.match(/^\s+- "\d+:\d+"/gm)).toEqual(['      - "443:443"']);
    expect(c).not.toMatch(/2375|2376|11434|docker\.sock/);
  });

  it('data lives on the host volume at /data, and the stack refuses to start if it is missing', () => {
    expect(app).toMatch(/source: \$\{JSA_DATA_DIR:-\/data\}\n\s+target: \/data/);
    expect(app).toMatch(/create_host_path: false/);
    expect(app).toMatch(/DATA_DIR: \/data/);
    expect(app).toMatch(/NODE_ENV: production/);
  });

  it('both containers restart after a crash or reboot, are hardened, and keep logs bounded', () => {
    for (const s of [app, caddy]) {
      expect(s).toMatch(/restart: unless-stopped/);
      expect(s).toMatch(/read_only: true/);
      expect(s).toMatch(/cap_drop: \[ALL\]/);
      expect(s).toMatch(/no-new-privileges:true/);
      expect(s).toMatch(/max-size: "10m"/);
    }
    expect(app).toMatch(/cap_add: \[CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID\]/);
    expect(caddy).toMatch(/cap_add: \[NET_BIND_SERVICE\]/);
  });

  it('secrets come from a root-only file outside the repository; none are in the repository', () => {
    expect(app).toMatch(/\$\{JSA_ENV_FILE:-\/etc\/job-agent\/backend\.env\}/);
    expect(caddy).not.toMatch(/backend\.env/); // Caddy never sees the app's secrets
    for (const f of ['deploy/aws/compose.yaml', 'deploy/aws/Caddyfile', 'deploy/aws/backend.env.example', 'deploy/aws/caddy.env.example']) {
      expect(read(f), f).not.toMatch(/=(?!<)[A-Za-z0-9_-]{32,}/);
    }
    expect(read('deploy/aws/backend.env.example')).toMatch(/^EMAIL_SENDING=disabled$/m);
    expect(read('deploy/aws/backend.env.example')).toMatch(/^AI_PROVIDER=none$/m);
    expect(read('deploy/aws/backend.env.example')).toMatch(/^# GOOGLE_CLIENT_ID=$/m);
  });
});

describe('R1.4 deploy/aws/Caddyfile', () => {
  const f = read('deploy/aws/Caddyfile');

  it('HTTPS only, with a short-lived Let\'s Encrypt certificate for the site address; no admin endpoint', () => {
    expect(f).toMatch(/admin off/);
    expect(f).toMatch(/auto_https disable_redirects/);
    expect(f).toMatch(/protocols h1 h2/);
    expect(f).toMatch(/\{\$SITE_ADDRESS\}:443 \{/);
    expect(f).toMatch(/issuer acme \{\s+profile shortlived\s+\}/);
    expect(f).toMatch(/default_sni \{\$SITE_ADDRESS\}/);
  });

  it('only /api/* reaches the app; anything else, or another Host, is 404; bodies capped at 5 MB', () => {
    expect(f).toMatch(/handle \/api\/\* \{\s+reverse_proxy app:8080/);
    expect(f).toMatch(/handle \{\s+respond 404\s+\}/);
    expect(f).toMatch(/\n:443 \{\s+header -Server\s+respond 404\s+\}/);
    expect(f).toMatch(/max_size 5MB/);
    expect(5 * 1000 * 1000).toBeGreaterThan(4.5 * 1024 * 1024); // above Vercel's limit and the 4 MB resume limit
  });

  it('logs never carry request headers (X-Proxy-Auth, CSRF token, cookies) or URIs (OAuth codes); no access log', () => {
    expect(f).toMatch(/request>headers delete/);
    expect(f).toMatch(/request>uri delete/);
    const site = f.slice(f.indexOf('{$SITE_ADDRESS}:443'));
    expect(site).not.toMatch(/^\s*log\b/m);
  });
});

describe('R1.4 boot order and container entrypoint', () => {
  it('Docker waits for the EBS mount', () => {
    expect(read('deploy/aws/docker-requires-data.conf')).toMatch(/^\[Unit\]\nRequiresMountsFor=\/data$/m);
  });

  it('the entrypoint makes a restored volume owner-only and never deletes or moves anything', () => {
    const e = read('deploy/docker-entrypoint.sh');
    expect(e).toMatch(/find "\$DATA_DIR" -type d -perm \/077 -exec chmod 700/);
    expect(e).toMatch(/find "\$DATA_DIR" -type f -perm \/077 -exec chmod 600/);
    expect(e).not.toMatch(/\brm\b|\bmv\b|Railway/);
  });

  it('the Vercel function targets the EC2 backend: retries a GET once while the app restarts, never a write', async () => {
    const { vercelPlatform } = await import('../../api/proxy.js');
    expect(vercelPlatform.unavailableRetry).toEqual({ retryMs: 2_000 });
    expect(vercelPlatform.timeoutMs).toBeLessThan(65_000); // Caddy's response_header_timeout is 65 s
    expect(read('api/proxy.js')).not.toMatch(/railway/i);
  });
});
