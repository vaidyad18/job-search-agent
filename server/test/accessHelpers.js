import crypto from 'node:crypto';

/** Test-only Cloudflare Access stand-ins: RSA keys, a JWKS endpoint and token minting. */
export const TEAM = 'testteam.cloudflareaccess.com';
export const ISSUER = `https://${TEAM}`;
export const AUD = 'a'.repeat(64);
export const OTHER_AUD = 'b'.repeat(64);

export function makeKey(kid) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function sign(key, claims = {}, header = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const h = b64({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header });
  const p = b64({ iss: ISSUER, aud: [AUD], iat: nowSec, nbf: nowSec, exp: nowSec + 600, sub: '', type: 'app', common_name: 'pages-proxy.access', ...claims });
  const s = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), key.privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}

/** A fake Cloudflare certs endpoint. `state.keys` can be changed to simulate rotation; `state.fail` to break it. */
export function fakeCerts(initialKeys) {
  const state = { keys: initialKeys, fail: false, calls: [] };
  const fn = async (url, opts) => {
    state.calls.push({ url, redirect: opts?.redirect });
    if (state.fail) throw new Error('network down');
    return new Response(JSON.stringify({ keys: state.keys.map((k) => k.jwk), public_cert: {}, public_certs: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  fn.state = state;
  return fn;
}

/** Time claims for a token minted at `ms` (to match a verifier with a simulated clock). */
export const at = (ms) => {
  const t = Math.floor(ms / 1000);
  return { iat: t, nbf: t, exp: t + 600 };
};
