import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { oauthRepository, emailRepository } from '../../repositories/gmailRepository.js';
import { settingsService } from '../settings/settingsService.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { AppError } from '../../utils/errors.js';
import { createPkce, buildAuthUrl, exchangeCode, refreshAccessToken, revokeToken, emailFromIdToken, KNOWN_SCOPES, GMAIL_METADATA_SCOPE } from '../../integrations/google.js';
import { logger } from '../../config/logger.js';
import { emailSendingEnabled } from './sendingSwitch.js';

const PROVIDER = 'google';
const STATE_TTL_MIN = 10;
let accessCache = null; // { token, expiresAt } — kept in memory only, never persisted or sent to the client

function assertConfigured() {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new AppError(400, 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (see docs/GMAIL_SETUP.md).', { code: 'GOOGLE_NOT_CONFIGURED' });
  if (!env.TOKEN_ENCRYPTION_KEY) throw new AppError(400, 'Set TOKEN_ENCRYPTION_KEY in .env before connecting Gmail.', { code: 'ENCRYPTION_NOT_CONFIGURED' });
}

export const gmailService = {
  async status() {
    const [token, settings, sentToday] = await Promise.all([oauthRepository.getToken(PROVIDER), settingsService.get(), emailRepository.countToday()]);
    const scopes = token?.scopes?.split(' ') ?? [];
    return {
      configured: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY),
      connected: !!token,
      // M8.3: automatic reply detection needs the optional metadata permission (see "Enable reply detection").
      can_read_replies: !!token && scopes.includes(GMAIL_METADATA_SCOPE),
      account_email: token?.account_email ?? null,
      scopes: token?.scopes?.split(' ') ?? [],
      connected_at: token?.updated_at ?? null,
      sent_today: sentToday,
      daily_limit: settings.daily_send_limit,
      sending_enabled: emailSendingEnabled(),
    };
  },

  /**
   * Begin OAuth: random state + PKCE verifier (encrypted at rest, 10-minute expiry). `enableReplies` (M8.3) adds the
   * optional metadata permission, and only when you clicked "Enable reply detection"; otherwise the scopes are unchanged.
   */
  async startAuth({ enableReplies = false } = {}) {
    assertConfigured();
    const state = crypto.randomBytes(24).toString('base64url');
    const { verifier, challenge } = createPkce();
    const expires = new Date(Date.now() + STATE_TTL_MIN * 60_000).toISOString().replace('T', ' ').slice(0, 19);
    await oauthRepository.saveState({ state, code_verifier_enc: encrypt(verifier), expires_at: expires });
    return { url: buildAuthUrl({ state, challenge, enableReplies }) };
  },

  /** OAuth redirect handler. Returns the email of the connected account. */
  async handleCallback({ code, state, error }) {
    if (error) throw new AppError(400, `Google sign-in was cancelled or failed (${error})`, { code: 'OAUTH_DENIED' });
    if (!code || !state) throw new AppError(400, 'Missing code or state', { code: 'OAUTH_INVALID' });
    const row = await oauthRepository.takeState(state);
    if (!row || new Date(row.expires_at.replace(' ', 'T') + 'Z') < new Date()) throw new AppError(400, 'Sign-in link expired or invalid. Please try connecting again.', { code: 'OAUTH_STATE_INVALID' });
    const tokens = await exchangeCode(code, decrypt(row.code_verifier_enc));
    const granted = String(tokens.scope || '').split(' ');
    if (!granted.includes('https://www.googleapis.com/auth/gmail.send')) {
      await revokeToken(tokens.access_token);
      throw new AppError(400, 'Permission to send email was not granted. Tick the "Send email on your behalf" box when connecting.', { code: 'OAUTH_SCOPE_MISSING' });
    }
    if (!tokens.refresh_token) throw new AppError(400, 'Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.', { code: 'OAUTH_NO_REFRESH' });
    const email = emailFromIdToken(tokens.id_token);
    await oauthRepository.upsertToken({ provider: PROVIDER, account_email: email, refresh_token_enc: encrypt(tokens.refresh_token), scopes: granted.filter((s) => KNOWN_SCOPES.includes(s)).join(' '), updated_at: new Date().toISOString().replace('T', ' ').slice(0, 19) });
    accessCache = { token: tokens.access_token, expiresAt: Date.now() + (Number(tokens.expires_in || 3600) - 60) * 1000 };
    logger.info('Gmail connected');
    return email;
  },

  async disconnect() {
    const token = await oauthRepository.getToken(PROVIDER);
    if (token) {
      try {
        await revokeToken(decrypt(token.refresh_token_enc));
      } catch {
        /* revoke is best effort */
      }
      await oauthRepository.deleteToken(PROVIDER);
    }
    accessCache = null;
  },

  async getAccessToken() {
    if (accessCache && accessCache.expiresAt > Date.now()) return accessCache.token;
    const row = await oauthRepository.getToken(PROVIDER);
    if (!row) throw new AppError(400, 'Gmail is not connected. Connect it in Settings.', { code: 'GMAIL_NOT_CONNECTED' });
    try {
      const t = await refreshAccessToken(decrypt(row.refresh_token_enc));
      accessCache = { token: t.access_token, expiresAt: Date.now() + (Number(t.expires_in || 3600) - 60) * 1000 };
      return accessCache.token;
    } catch (err) {
      if (err.code === 'GMAIL_RECONNECT_REQUIRED') await oauthRepository.deleteToken(PROVIDER);
      throw err;
    }
  },

  async accountEmail() {
    return (await oauthRepository.getToken(PROVIDER))?.account_email ?? null;
  },

  __resetCache: () => (accessCache = null),
};
