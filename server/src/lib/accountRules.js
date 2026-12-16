// The rules a person's own account details follow, shared by sign-up and by the
// Settings > Profile change (ADR 0024). One place, so the two forms can never accept
// different things.
//
// Deliberately small. The store's accounts are a handful of people who all see
// everything (`users.role` authorizes nothing, ADR 0017), so a password rule beyond a
// minimum length would only make the owners write it down. The email ending is a
// spelling rule and nothing more: with no confirmation email it proves nothing about who
// typed it, which is why sign-up is guarded by the store code instead.

const EMAIL_DOMAIN = '@leyblestore.com';
const MIN_PASSWORD_CHARS = 6;
// bcrypt reads only the first 72 BYTES of a password and ignores the rest, so a longer
// one would "work" while silently meaning something shorter. Refuse it instead.
const MAX_PASSWORD_BYTES = 72;
const MAX_NAME_CHARS = 255; // users.full_name VARCHAR(255)
const MAX_EMAIL_CHARS = 255; // users.email VARCHAR(255)
// The same cost `server/db/create-user.js` uses, so an account made here is hashed
// exactly like one made by the script.
const BCRYPT_COST = 12;

function normalizeEmail(raw) {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function normalizeName(raw) {
  return typeof raw === 'string' ? raw.trim() : '';
}

// Each check answers null when the value is fine, or the plain sentence to show.
function nameProblem(name) {
  if (!name) return 'Enter your name.';
  if (name.length > MAX_NAME_CHARS) return 'That name is too long.';
  return null;
}

function emailProblem(email) {
  if (!email) return 'Enter your email address.';
  if (email.length > MAX_EMAIL_CHARS) return 'That email address is too long.';
  const local = email.endsWith(EMAIL_DOMAIN) ? email.slice(0, -EMAIL_DOMAIN.length) : null;
  if (local === null || !local || /[\s@]/.test(local)) {
    return `The email address must end in ${EMAIL_DOMAIN}.`;
  }
  return null;
}

function passwordProblem(password) {
  if (typeof password !== 'string' || !password) return 'Enter a password.';
  if ([...password].length < MIN_PASSWORD_CHARS) {
    return `The password needs at least ${MIN_PASSWORD_CHARS} characters.`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    return 'That password is too long. Use 72 letters or fewer.';
  }
  return null;
}

const EMAIL_TAKEN = 'An account already uses that email address.';

// Any account, active or not: a deactivated account still owns its email, and reusing
// it would put a second person behind the name on that account's past orders.
async function emailInUse(db, email, exceptUserId = null) {
  const { rows } = await db.query(
    'SELECT 1 FROM users WHERE LOWER(email) = $1 AND ($2::int IS NULL OR id <> $2) LIMIT 1',
    [email, exceptUserId]
  );
  return rows.length > 0;
}

module.exports = {
  EMAIL_DOMAIN,
  MIN_PASSWORD_CHARS,
  BCRYPT_COST,
  EMAIL_TAKEN,
  normalizeEmail,
  normalizeName,
  nameProblem,
  emailProblem,
  passwordProblem,
  emailInUse,
};
