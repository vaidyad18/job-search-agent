/**
 * EMAIL_SENDING defaults to disabled in every environment; only an explicit EMAIL_SENDING=enabled turns sending on.
 * The suite itself runs with EMAIL_SENDING=enabled (vitest.config.js) so the send-path tests can use a fake Gmail;
 * these tests therefore check the default in separate Node processes started without it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { emailSendingEnabledFrom } from '../src/config/env.js';
import { __setEmailSendingForTest, emailSendingEnabled } from '../src/services/gmail/sendingSwitch.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { TEST_HASH, TEST_SESSION_SECRET } from './authHelpers.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASS_THROUGH = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'WINDIR'];
const BASE = { DATABASE_FILE: ':memory:', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock', ALLOWED_HOSTS: '', CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: '', PROXY_SHARED_SECRET: '', APP_PASSWORD_HASH: '', SESSION_SECRET: '' };
// Production refuses to start without sign-in and a proxy credential.
const PRODUCTION = { NODE_ENV: 'production', APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET, PROXY_SHARED_SECRET: crypto.randomBytes(32).toString('base64url') };
const ENVIRONMENTS = { development: { NODE_ENV: 'development' }, test: { NODE_ENV: 'test' }, production: PRODUCTION };
// A developer's own .env could set EMAIL_SENDING; with one present, the "absent" case below cannot be isolated.
const DOTENV_PRESENT = ['../.env', '.env'].some((p) => fs.existsSync(path.join(SERVER_DIR, p)));

/** Load the real config module in a fresh Node process and report the switch. `EMAIL_SENDING: undefined` = absent. */
function sendingIn(extra) {
  const env = { ...Object.fromEntries(PASS_THROUGH.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])), ...BASE, ...extra };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const code = "const { env } = await import('./src/config/env.js'); process.stdout.write(JSON.stringify({ enabled: env.EMAIL_SENDING_ENABLED, node_env: env.NODE_ENV }));";
  return new Promise((resolve, reject) =>
    execFile(process.execPath, ['--input-type=module', '-e', code], { cwd: SERVER_DIR, env, timeout: 20_000 }, (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(JSON.parse(stdout))))
  );
}

describe('EMAIL_SENDING default', () => {
  it('only the exact value "enabled" turns sending on', () => {
    expect(emailSendingEnabledFrom(undefined)).toBe(false);
    expect(emailSendingEnabledFrom('')).toBe(false);
    expect(emailSendingEnabledFrom('disabled')).toBe(false);
    expect(emailSendingEnabledFrom('true')).toBe(false);
    expect(emailSendingEnabledFrom('enabled')).toBe(true);
  });

  for (const [name, vars] of Object.entries(ENVIRONMENTS)) {
    it(`is disabled when EMAIL_SENDING is blank in ${name}, and needs EMAIL_SENDING=enabled`, async () => {
      expect(await sendingIn({ ...vars, EMAIL_SENDING: '' })).toEqual({ enabled: false, node_env: name });
      expect(await sendingIn({ ...vars, EMAIL_SENDING: 'disabled' })).toEqual({ enabled: false, node_env: name });
      expect(await sendingIn({ ...vars, EMAIL_SENDING: 'enabled' })).toEqual({ enabled: true, node_env: name });
    });

    it.skipIf(DOTENV_PRESENT)(`is disabled when EMAIL_SENDING is absent from the environment in ${name}`, async () => {
      expect(await sendingIn({ ...vars, EMAIL_SENDING: undefined })).toEqual({ enabled: false, node_env: name });
    });
  }

  it('an invalid value is refused at startup rather than guessed', async () => {
    await expect(sendingIn({ NODE_ENV: 'development', EMAIL_SENDING: 'yes' })).rejects.toThrow(/EMAIL_SENDING/);
  });
});

describe('with sending disabled, everything up to the send still works', () => {
  afterEach(() => __setEmailSendingForTest(null));

  it('drafts, edits and approves; the send is refused with nothing reserved, recorded or counted', async () => {
    __setEmailSendingForTest(false);
    expect(emailSendingEnabled()).toBe(false);
    const gmailCalls = [];
    __setGoogleFetch(async (url, opts) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com', email_verified: true })).toString('base64url')}.y`;
        return new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid email https://www.googleapis.com/auth/gmail.send', id_token: idToken }), { headers: { 'content-type': 'application/json' } });
      }
      gmailCalls.push(url);
      return new Response('{}', { headers: { 'content-type': 'application/json' } });
    });
    gmailService.__resetCache();
    const { body: start } = await api.post('/api/gmail/oauth/start');
    await api.get(`/api/gmail/oauth/callback?code=c&state=${new URL(start.url).searchParams.get('state')}`);
    const status = (await api.get('/api/gmail/status')).body;
    expect(status).toMatchObject({ connected: true, sending_enabled: false, sent_today: 0 });

    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue(goodDraft);
    const gen = await api.post('/api/outreach/generate').send({ job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    expect(gen.status).toBe(201);
    expect((await api.put(`/api/outreach/${gen.body.id}/content`).send({ subject: 'Hello', body: `${goodDraft.body}\n` })).status).toBe(200);
    expect((await api.post(`/api/outreach/${gen.body.id}/approve`)).status).toBe(200);

    // Recipient confirmation is still checked first: a wrong address is refused for that reason.
    const wrong = await api.post(`/api/outreach/${gen.body.id}/send`).send({ confirm_to: 'someone@else.com' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('CONFIRMATION_MISMATCH');
    const send = await api.post(`/api/outreach/${gen.body.id}/send`).send({ confirm_to: 'priya@acme.com' });
    expect(send.status).toBe(503);
    expect(send.body.error.code).toBe('EMAIL_SENDING_DISABLED');
    expect(gmailCalls).toEqual([]);
    expect((await getDb()('email_messages').count({ n: '*' }).first()).n).toBe(0);
    expect((await api.get('/api/gmail/status')).body.sent_today).toBe(0);
  });
});
