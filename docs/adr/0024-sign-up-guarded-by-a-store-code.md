# Sign-up on the Sign-in Screen, Guarded by One Store Code

**Status:** Settled (2026-12-15).  
**Origin:** The owner, asking for a way to make and change accounts without the script: "i also want a registration or signup flow, just simple, simple password, leyblestore.com email, no confirmation needed." Offered three ways to protect it, the owner chose: "Sign in screen, with password."  
**Code:** the routes `POST /auth/signup` and `PATCH /auth/me` in [`server/src/routes/auth.js`](../../server/src/routes/auth.js), the guard in [`server/src/lib/signupGuard.js`](../../server/src/lib/signupGuard.js), the rules in [`server/src/lib/accountRules.js`](../../server/src/lib/accountRules.js), the form in [`client/src/pages/SignupPage.jsx`](../../client/src/pages/SignupPage.jsx), the Profile edit in [`client/src/pages/settings/ProfileSection.jsx`](../../client/src/pages/settings/ProfileSection.jsx), tests in [`server/test/account-signup-and-profile.test.js`](../../server/test/account-signup-and-profile.test.js) and [`client/test/account-signup-and-profile.test.mjs`](../../client/test/account-signup-and-profile.test.mjs)  
**See also:** [ADR 0017](0017-receipt-numbers-keyed-to-user-accounts.md) (one account per person, receipt numbers per account)

## Context

Until now an account could only be made by a script on the server (`server/db/create-user.js`,
`server/db/setup-accounts.js`), and nobody could change their own name or password in the
app. The owner wants both from the app.

Two facts decide how sign-up must be protected:

- **There is no confirmation email.** An email ending in `@leyblestore.com` is a spelling
  rule. It proves nothing about who typed it.
- **Every account sees everything.** `users.role` authorizes nothing (ADR 0017), so a new
  account has the same access to customers, prices and orders as the owners'.

So an open sign-up form would let anyone who has the app make a full account.

## Decision

- **Sign-up sits on the sign-in screen**: a "Create an account" link opens a form with
  name, email, password and **store code**.
- **One store code, held as the server setting `SIGNUP_CODE`.** The owner sets it. Its value
  never goes into the app, the repository, a test, a log or a response. **No setting, or an
  empty one, and sign-up is off**: the server answers "Sign-up is switched off." and no
  account can be made. The link is always shown; the form shows what the server says.
- **The code is checked first**, before anything else about the request, in constant time.
  A wrong code never reveals whether an email already has an account.
- **Five wrong codes from one address within 15 minutes lock that address out for 15
  minutes.** The address is the last `X-Forwarded-For` entry: both hosts put a proxy in
  front and add the caller's address to the end of that header, and a caller can only
  write entries before it. The lock-out is kept in the server's memory.
- **The rules:** a name; an email that is trimmed, lower-cased, ends in `@leyblestore.com`
  and belongs to no account, active or not; a password of at least 6 characters (and at
  most 72 bytes, bcrypt's limit). Hashed at the same cost as `create-user.js`, with its
  default `role`.
- **A sign-up signs the person in exactly as a login does** — the same answer, session and
  device handling — so the tablet remembers the account and it takes its receipt number the
  ordinary way (ADR 0017). Number allocation is unchanged.
- **A person changes their own name, email and password** in Settings > Profile. The name
  needs nothing more; an email or a password needs the current password. Nobody edits
  anyone else's account. The session stays live: the server signs the same session into a
  fresh token carrying the new identity. Both forms need a connection and queue nothing.

## Considered

- **Sign-up only from inside the app, by someone already signed in** (firstmate's
  recommendation). The safest: only a person who already has an account can make one. Not
  chosen; the owner wanted it on the sign-in screen.
- **Fully open sign-up, limited to the email ending.** Rejected: with no confirmation the
  ending proves nothing, and every account has full access.

## Consequences

- **Sign-up is off until the owner sets `SIGNUP_CODE`** on the server (Northflank for
  production, the Render dashboard for staging). Changing the code is changing that
  setting; a code that leaked is replaced the same way.
- Every tablet in the store reaches the server from the shop's one internet address, so the
  lock-out is in practice **per shop**: five wrong codes from any tablet stop sign-up from
  all of them for 15 minutes. Signing in is not affected.
- On Render the address the lock-out sees depends on what Render adds to
  `X-Forwarded-For`, which Render does not document; if it adds the address of a proxy in
  front of it, callers behind that proxy share one lock-out. Northflank documents that it
  adds the connecting client's address.
- The lock-out is forgotten when the server restarts. That gives back at most the 15
  minutes it would have given back anyway.
- An order shows its seller by the account's **current** name, so a renamed account's past
  orders show the new name. Saving the seller's name on each order is not part of this.
- An account made this way gets `role = 'admin'`, like every other account. Roles,
  deactivating an account and resetting someone else's password are still not in the app.
