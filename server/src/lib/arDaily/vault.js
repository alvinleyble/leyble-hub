// The saved AR login, sealed for the database and opened only for one reading.
//
// AES-256-GCM with a fresh 12-byte nonce on every save. The key is derived with
// HKDF-SHA256 from the server setting AR_LOGIN_SECRET (at least 32 characters), which
// lives only in the server's environment: never in the database, the repository, a log
// or a response. What is stored is nonce ‖ ciphertext ‖ tag, and nothing else; without
// the secret it reads as noise. A changed secret cannot open what an older one sealed:
// the tag check fails and the login has to be typed again.
//
// Nothing here logs, and no error it throws carries a value: an error's message names
// only what went wrong.

const crypto = require('node:crypto');

const MIN_SECRET = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const INFO = 'leyble-hub ar daily login v1';
const SALT = 'leyble-hub/ar-daily-login';
const AAD = Buffer.from('ar-daily-login:v1');

/** The secret, or null when this server has none (the daily reading is then off). */
function secretFrom(env = process.env) {
  const s = env.AR_LOGIN_SECRET;
  return typeof s === 'string' && s.length >= MIN_SECRET ? s : null;
}

function keyFrom(secret) {
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.from(SALT), Buffer.from(INFO), 32));
}

class UnreadableLogin extends Error {
  constructor() {
    super('The saved AR login cannot be read with this server\'s AR_LOGIN_SECRET');
    this.code = 'login_unreadable';
  }
}

/** Seal { user, password } → a Buffer for ar_daily_login.sealed. */
function seal({ user, password }, secret) {
  if (!secret) throw new Error('No AR_LOGIN_SECRET');
  const nonce = crypto.randomBytes(NONCE_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFrom(secret), nonce);
  cipher.setAAD(AAD);
  const body = Buffer.from(JSON.stringify({ u: String(user), p: String(password) }), 'utf8');
  const out = Buffer.concat([nonce, cipher.update(body), cipher.final(), cipher.getAuthTag()]);
  body.fill(0);
  return out;
}

/** Open a sealed login → { user, password }; throws UnreadableLogin when it cannot. */
function open(sealed, secret) {
  if (!secret || !Buffer.isBuffer(sealed) || sealed.length <= NONCE_BYTES + TAG_BYTES) throw new UnreadableLogin();
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  const body = sealed.subarray(NONCE_BYTES, sealed.length - TAG_BYTES);
  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFrom(secret), nonce);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new UnreadableLogin();
  }
  try {
    const { u, p } = JSON.parse(plain.toString('utf8'));
    if (typeof u !== 'string' || typeof p !== 'string') throw new UnreadableLogin();
    return { user: u, password: p };
  } catch {
    throw new UnreadableLogin();
  } finally {
    plain.fill(0);
  }
}

module.exports = { MIN_SECRET, secretFrom, seal, open, UnreadableLogin };
