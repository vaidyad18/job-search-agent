#!/usr/bin/env node
/**
 * Credential setup for the single-user sign-in. Runs locally; nothing is sent anywhere and nothing is written to disk.
 *
 *   npm run auth:hash-password -w server   asks for the password twice (hidden) and prints APP_PASSWORD_HASH=…
 *   npm run auth:secret -w server          prints a new random secret (for SESSION_SECRET or PROXY_SHARED_SECRET)
 *
 * Copy the printed line into the laptop's .env yourself. The password is never printed or stored.
 */
import crypto from 'node:crypto';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../src/auth/password.js';

function readHidden(prompt) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    // Piped input (e.g. CI): read one line. Interactive use is preferred, so the password stays out of shell history.
    return new Promise((resolve) => {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => (data += c));
      stdin.on('end', () => resolve(data.split(/\r?\n/)[0] ?? ''));
    });
  }
  return new Promise((resolve, reject) => {
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (fn) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      stdout.write('\n');
      fn();
    };
    function onData(chunk) {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(value));
        if (ch === '\u0003') return done(() => reject(new Error('Cancelled')));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    }
    stdin.on('data', onData);
  });
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'secret') {
    console.log(crypto.randomBytes(32).toString('base64url'));
    return;
  }
  if (cmd === 'hash-password') {
    const first = await readHidden(`New password (at least ${MIN_PASSWORD_LENGTH} characters; a long passphrase is best): `);
    if (process.stdin.isTTY) {
      const second = await readHidden('Repeat the password: ');
      if (first !== second) throw new Error('The passwords did not match. Nothing was generated.');
    }
    const hash = await hashPassword(first);
    console.log('\nAdd this line to the laptop .env (replace any existing APP_PASSWORD_HASH line):\n');
    console.log(`APP_PASSWORD_HASH=${hash}`);
    console.log('\nChanging the hash signs out every existing session.');
    return;
  }
  console.error('Usage: node scripts/authSetup.js hash-password | secret');
  process.exitCode = 2;
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
