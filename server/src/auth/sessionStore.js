import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Server-side sessions for the single user.
 *
 * - A session id is 32 bytes from crypto.randomBytes. The cookie carries `<id>.<HMAC-SHA256(SESSION_SECRET, id)>`, so a
 *   tampered or forged cookie is rejected before any lookup, and changing SESSION_SECRET signs everyone out.
 * - The store keeps only SHA-256(id) — never a usable token — with the expiry and a fingerprint of the current password
 *   hash, so changing the password also signs everyone out.
 * - Sessions survive a backend restart (needed whenever the Quick Tunnel URL changes): they are saved to a small JSON
 *   file next to the database (mode 600, written atomically). With an in-memory database (tests) nothing is written.
 * - The CSRF token is derived from the session id (HMAC with a separate label), so it needs no storage and changes with
 *   every login.
 */
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const SIG_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_SESSIONS = 20;

export function createSessionStore({ secret, passwordFingerprintSource, ttlMs, file = null, now = () => Date.now(), maxSessions = MAX_SESSIONS, onSaveError = () => {} }) {
  if (typeof secret !== 'string' || secret.length < 43) throw new Error('A strong session secret is required');
  const hmac = (label, v) => crypto.createHmac('sha256', secret).update(`${label}:${v}`).digest('base64url');
  const fingerprint = hmac('pw', passwordFingerprintSource);
  const hashId = (id) => crypto.createHash('sha256').update(id).digest('hex');
  const sessions = new Map(); // sha256(id) → { exp, created, fp }

  if (file) load();

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(raw?.sessions || {})) {
        if (/^[0-9a-f]{64}$/.test(k) && Number.isFinite(v?.exp) && Number.isFinite(v?.created) && typeof v?.fp === 'string') sessions.set(k, { exp: v.exp, created: v.created, fp: v.fp });
      }
    } catch {
      /* no file yet, or unreadable: start with no sessions (everyone signs in again) */
    }
    prune();
  }

  // A failed write keeps the sessions in memory (they just won't survive a restart); it never blocks sign-in.
  function save() {
    if (!file) return;
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: Object.fromEntries(sessions) }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      onSaveError(err);
    }
  }

  function prune() {
    const t = now();
    for (const [k, v] of sessions) if (v.exp <= t || v.fp !== fingerprint) sessions.delete(k);
    // Keep only the newest sessions.
    const extra = sessions.size - maxSessions;
    if (extra > 0) [...sessions.entries()].sort((a, b) => a[1].created - b[1].created).slice(0, extra).forEach(([k]) => sessions.delete(k));
  }

  /** Parse and verify a cookie value; returns the session id or null. Constant-time signature check. */
  function verifyToken(token) {
    if (typeof token !== 'string' || token.length !== 87) return null;
    const [id, sig] = token.split('.');
    if (!ID_RE.test(id || '') || !SIG_RE.test(sig || '')) return null;
    const expected = Buffer.from(hmac('sid', id));
    const got = Buffer.from(sig);
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
    return id;
  }

  return {
    /** Create a session; returns { token, csrfToken, expiresAt }. */
    create() {
      const id = crypto.randomBytes(32).toString('base64url');
      const t = now();
      const exp = t + ttlMs;
      sessions.set(hashId(id), { exp, created: t, fp: fingerprint });
      prune();
      save();
      return { token: `${id}.${hmac('sid', id)}`, csrfToken: hmac('csrf', id), expiresAt: exp };
    },
    /** Look up a cookie value; returns { id, csrfToken, expiresAt } or null (expired sessions are removed). */
    get(token) {
      const id = verifyToken(token);
      if (!id) return null;
      const key = hashId(id);
      const s = sessions.get(key);
      if (!s) return null;
      if (s.exp <= now() || s.fp !== fingerprint) {
        sessions.delete(key);
        save();
        return null;
      }
      return { id, csrfToken: hmac('csrf', id), expiresAt: s.exp };
    },
    destroy(id) {
      if (id && sessions.delete(hashId(id))) save();
    },
    /** Constant-time CSRF token check for a session. */
    checkCsrf(session, value) {
      if (!session || typeof value !== 'string' || value.length > 128) return false;
      const a = Buffer.from(value);
      const b = Buffer.from(session.csrfToken);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    },
    size: () => sessions.size,
  };
}
