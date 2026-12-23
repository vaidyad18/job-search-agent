import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export const GMAIL_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.send'];
/**
 * M8.3, optional: read message headers and labels (never bodies, snippets or attachments). Requested only when you click
 * "Enable reply detection"; never part of the normal connection. gmail.readonly is never requested.
 */
export const GMAIL_METADATA_SCOPE = 'https://www.googleapis.com/auth/gmail.metadata';
/** Scopes the app may store as granted (anything else Google reports is ignored). */
export const KNOWN_SCOPES = [...GMAIL_SCOPES, GMAIL_METADATA_SCOPE];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

let fetchImpl = (...a) => fetch(...a);
export const __setGoogleFetch = (f) => (fetchImpl = f);

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function createPkce() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function buildAuthUrl({ state, challenge, enableReplies = false }) {
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    scope: (enableReplies ? KNOWN_SCOPES : GMAIL_SCOPES).join(' '),
    access_type: 'offline', // we need a refresh token
    prompt: 'consent', // ensures a refresh token is returned on reconnect
    include_granted_scopes: 'false',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${AUTH_URL}?${params}`;
}

async function tokenRequest(params) {
  let res;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new AppError(502, `Could not reach Google: ${err.message}`, { code: 'GOOGLE_UNAVAILABLE' });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (data.error === 'invalid_grant') throw new AppError(401, 'Google authorization expired or was revoked. Reconnect Gmail in Settings.', { code: 'GMAIL_RECONNECT_REQUIRED' });
    throw new AppError(502, `Google token error: ${data.error_description || data.error || res.status}`, { code: 'GOOGLE_TOKEN_ERROR' });
  }
  return data;
}

export const exchangeCode = (code, verifier) => tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: env.GOOGLE_REDIRECT_URI });
export const refreshAccessToken = (refreshToken) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });

export async function revokeToken(token) {
  try {
    await fetchImpl(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, { method: 'POST', signal: AbortSignal.timeout(10000) });
  } catch {
    /* best effort */
  }
}

/** Email from the id_token received directly from Google's token endpoint over TLS (OIDC permits skipping signature checks here). */
export function emailFromIdToken(idToken) {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
    return payload.email_verified === false ? null : payload.email || null;
  } catch {
    return null;
  }
}

const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim(); // prevent header injection
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

/** Build an RFC 2822 message (plain text, UTF-8, base64 body). */
export function buildMime({ from, to, subject, body }) {
  const lines = [
    `From: ${clean(from)}`,
    `To: ${clean(to)}`,
    `Subject: ${encodeHeader(clean(subject))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(body).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n'),
  ];
  return lines.join('\r\n');
}

/**
 * Send via Gmail API. Throws AppError with details.outcome:
 *  'not_sent' — Google returned an error response (safe to retry)
 *  'unknown'  — network failure/timeout; the email may or may not have been sent
 */
export async function gmailSend(accessToken, mime, threadId) {
  let res;
  try {
    res = await fetchImpl(SEND_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: b64url(Buffer.from(mime, 'utf8')), ...(threadId ? { threadId } : {}) }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new AppError(502, `Lost connection to Gmail while sending (${err.message}). Check your Gmail "Sent" folder before retrying.`, { code: 'GMAIL_SEND_UNKNOWN', details: { outcome: 'unknown' } });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    const code = res.status === 401 ? 'GMAIL_RECONNECT_REQUIRED' : res.status === 429 ? 'GMAIL_RATE_LIMITED' : 'GMAIL_SEND_FAILED';
    throw new AppError(res.status === 401 ? 401 : 502, `Gmail did not send the email: ${msg}`, { code, details: { outcome: 'not_sent', status: res.status } });
  }
  return { id: data.id, threadId: data.threadId };
}

// ---- M8.3: reading the threads this app sent (optional gmail.metadata permission) --------------------------------
const THREAD_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/threads/';
/** The only headers ever requested. Never the subject; never message text (the metadata scope can't return it). */
export const REPLY_HEADERS = ['From', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence', 'Content-Type'];
export const isGmailId = (id) => /^[0-9a-f]{6,32}$/i.test(String(id || ''));

/**
 * One thread's messages as metadata: ids, labels, arrival time and the REPLY_HEADERS. `format=metadata` (no bodies,
 * snippets or attachments) and a field mask, so nothing else crosses the wire. Headers are reduced to a small object at
 * once; the response is never logged. Errors carry a safe code and never Gmail's own message text:
 *   GMAIL_RECONNECT_REQUIRED (401) · READ_SCOPE_MISSING (403) · THREAD_NOT_FOUND (404) · GMAIL_RATE_LIMITED (429, or a
 *   403 rate-limit reason) · GMAIL_UNAVAILABLE (network, 5xx) · GMAIL_READ_FAILED (anything else).
 */
export async function gmailThreadMetadata(accessToken, threadId) {
  if (!isGmailId(threadId)) throw new AppError(400, 'Not a Gmail thread id', { code: 'THREAD_NOT_FOUND' });
  const params = new URLSearchParams({ format: 'metadata', fields: 'messages(id,threadId,labelIds,internalDate,payload(mimeType,headers))' });
  for (const h of REPLY_HEADERS) params.append('metadataHeaders', h);
  let res;
  try {
    res = await fetchImpl(`${THREAD_URL}${threadId}?${params}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new AppError(502, 'Gmail couldn’t be reached', { code: 'GMAIL_UNAVAILABLE' });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reasons = JSON.stringify(data?.error?.errors?.map((e) => e.reason) ?? []);
    const code =
      res.status === 401 ? 'GMAIL_RECONNECT_REQUIRED'
      : res.status === 429 || /rateLimit/i.test(reasons) ? 'GMAIL_RATE_LIMITED'
      : res.status === 403 ? 'READ_SCOPE_MISSING'
      : res.status === 404 ? 'THREAD_NOT_FOUND'
      : res.status >= 500 ? 'GMAIL_UNAVAILABLE'
      : 'GMAIL_READ_FAILED';
    throw new AppError(res.status === 401 ? 401 : 502, 'Gmail could not return this thread', { code, details: { status: res.status } });
  }
  return (Array.isArray(data.messages) ? data.messages : []).map((m) => {
    const headers = {};
    for (const h of m.payload?.headers ?? []) {
      const name = String(h.name || '').toLowerCase();
      if (REPLY_HEADERS.some((x) => x.toLowerCase() === name) && !(name in headers)) headers[name] = String(h.value ?? '').slice(0, 500);
    }
    return { id: String(m.id), threadId: String(m.threadId || threadId), labelIds: Array.isArray(m.labelIds) ? m.labelIds.map(String) : [], internalDate: Number(m.internalDate) || 0, mimeType: String(m.payload?.mimeType || ''), headers };
  });
}
