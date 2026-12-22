import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Explicit values for every setting a developer's .env could hold that changes startup. Blank means "unset / use the
 * default" (existing env vars win over .env), so a local .env cannot change what these tests exercise.
 */
const BASE_ENV = {
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  DATABASE_FILE: ':memory:',
  TOKEN_ENCRYPTION_KEY: '0'.repeat(64),
  AI_PROVIDER: 'mock',
  BROWSER_RENDERING: 'off',
  LOG_LEVEL: 'info',
  ALLOWED_HOSTS: '',
  CF_ACCESS_TEAM_DOMAIN: '',
  CF_ACCESS_AUD: '',
  PROXY_SHARED_SECRET: '',
  EMAIL_SENDING: '',
  APP_PASSWORD_HASH: '',
  SESSION_SECRET: '',
  SESSION_TTL_HOURS: '',
  // The background runner stays at its default (on), as in a real deployment; it must not affect start or exit.
  TASK_RUNNER: '',
  TASK_POLL_INTERVAL_MS: '',
};

// Windows needs these to start Node at all (crypto, sockets); harmless elsewhere.
const PASS_THROUGH = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'WINDIR'];

/** A port the OS reports as free right now (bound to port 0, then released). */
export async function freePort() {
  const srv = net.createServer();
  await new Promise((resolve, reject) => srv.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

const live = new Set();

/** Wait for a child to exit; SIGKILL it if SIGTERM has not worked within `ms`. */
function stop(child, ms = 5000) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => child.kill('SIGKILL'), ms);
    child.once('exit', () => {
      clearTimeout(kill);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

/** Stop every server process still running (use in afterEach), waiting until each has exited. */
export async function stopAllServers() {
  await Promise.all([...live].map((c) => stop(c)));
}

/**
 * Start the real server (src/index.js) as a separate process. Pass CLIENT_ORIGIN (the allowed browser origin) in
 * `extraEnv` when the test sends Origin headers.
 * Resolves once it has either logged "API listening" ({ listening: true, url }) or exited ({ code, signal }).
 * If neither happens within `readyMs`, the process is killed and { timeout: true } is returned, with its output,
 * so a slow or stuck start shows up as a clear assertion failure rather than a test timeout.
 * `out` is live: it keeps collecting output after resolving. `stop()` ends the process and waits for its exit.
 */
export async function startServer(extraEnv = {}, { readyMs = 15_000 } = {}) {
  const port = extraEnv.PORT ?? String(await freePort());
  const env = { ...Object.fromEntries(PASS_THROUGH.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])), ...BASE_ENV, ...extraEnv, PORT: port };
  const child = spawn(process.execPath, ['src/index.js'], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  live.add(child);
  child.once('exit', () => live.delete(child));

  let out = '';
  const result = await new Promise((resolve) => {
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    child.stdout.on('data', (d) => {
      out += d;
      if (/API listening/.test(out)) done({ listening: true });
    });
    child.stderr.on('data', (d) => (out += d));
    child.once('error', (err) => done({ spawnError: err.message }));
    // 'close' (not 'exit') fires after stdout/stderr are drained, so `out` holds the full error message.
    child.once('close', (code, signal) => done({ code, signal }));
    const timer = setTimeout(() => {
      done({ timeout: true });
      child.kill('SIGKILL');
    }, readyMs);
  });

  return {
    ...result,
    port: Number(port),
    url: `http://127.0.0.1:${port}`,
    child,
    get out() {
      return out;
    },
    stop: () => stop(child),
  };
}
