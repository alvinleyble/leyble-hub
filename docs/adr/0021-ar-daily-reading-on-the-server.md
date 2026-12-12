# The AR Daily Reading Runs on the Server, with the AR Login Kept There

**Status:** Settled (2026-12-13)  
**Origin:** Owner's request and acceptance, 2026-12-13 ("Okay, im good with all")  
**Code:** [`server/src/lib/arDaily/`](../../server/src/lib/arDaily/) (job, flow, address rule, sealed login), migration [`061_ar_daily_reading.sql`](../../server/db/migrations/061_ar_daily_reading.sql), `GET /partnerkonnect/daily` and `PUT`/`DELETE /partnerkonnect/daily/login` in [`server/src/routes/partnerkonnect.js`](../../server/src/routes/partnerkonnect.js); on the device [`client/src/offline/arDaily.js`](../../client/src/offline/arDaily.js), [`ArDailyReadingRow.jsx`](../../client/src/pages/settings/ArDailyReadingRow.jsx) and the line in [`NeedsAttentionModal.jsx`](../../client/src/components/pos/NeedsAttentionModal.jsx)  
**See also:** [CONTEXT.md, "Daily reading"](../../CONTEXT.md)

## Context

Incoming Supplies checks what the supplier's statement site (called "AR" on every
screen) bills against the SIVs the store entered. Until now the AR was read only when a
person opened the app's AR screen and signed in. The login is saved on that phone,
encrypted by Android behind the fingerprint or screen lock, and the choice of
2026-12-11 was that it never reaches the app's server.

The owner asked for a reading nobody sees, once a day at some moment between 4 pm and
6 pm on weekdays, and for a failed day to show in the Needs Attention details by kind,
so they can tell a connection problem from a password problem.

## Decision

The server reads the AR by itself, and the AR login is kept on the server for it. This
replaces the 2026-12-11 choice for this one use; the login saved on a phone for one-tap
sign-in is unchanged.

- **When.** Once per Manila day, Monday to Friday, at a moment between 16:00 and 18:00
  Asia/Manila that is not the same minute every day. The day is claimed in the database
  before anything is sent, so a restart or a second server never signs in twice. Saving
  a login reads once straight away and counts as that day's sign-in.
- **How.** Plain page requests with cookies, no browser: the sign-in page, the sign-in,
  the portal home, its link into the statement's part of the site, the statement, the
  Offsetting Summary once, and sign-out. The statement is read with the same page reader
  the phone runs inside the AR's page; the server runs a generated copy of it
  (`client-copy/`, written by `copyClientReader.js`) and a test fails the moment the copy
  and the client file differ. The reading is saved through the same path as a phone's,
  marked as read by the server.
- **One try.** One sign-in a day and no retry. A refused login is forgotten and stops
  the job until a person types it again in Settings. After the login was posted,
  anything but a clear sign-in stops the job the same way. A failure before the post (no
  connection, a sign-in page that is not as expected) leaves the job running for the
  next weekday.
- **A failed day** is shown in the Needs Attention details as one line, by kind: no
  connection to the AR; the AR refused the password; the AR's page was not as expected;
  the daily reading did not run; or the saved login must be typed again. Only the latest
  failure, with how many weekdays in a row, and gone after a later reading by the server.
  Behind Settings > Show everything, like the rest of Incoming Supplies.

## Considered

- **One tablet at the store, in the background.** Keeps the login on the phone, but
  depends on that one tablet being on, charged and online between 4 and 6 pm, and needs a
  background browser on Android that is easy to stop without anyone noticing. The fallback
  if the AR refuses a sign-in from where the server lives; not built.
- **Only the one tap.** Nothing new to keep safe, but the reading happens only on the days
  someone remembers, which is what the request is about.

## Safeguards

- The login is sealed with AES-256-GCM, a fresh nonce on every save, under a key derived
  by HKDF-SHA256 from `AR_LOGIN_SECRET` (an environment setting of at least 32
  characters, never in the database, the repository or a log). With no secret the daily
  reading is off and nothing is stored. A changed secret cannot open the saved login: the
  job stops and Settings asks for it again.
- Typed once in Settings, sent straight to the server (never queued, never kept on the
  device), never shown again and never sent back. No answer, log line, audit row or error
  carries any part of it; body-parser errors are logged without the body.
- Requests go only to `https` on the AR's host, ports 1007 and 443, decided in one place
  (`site.js`). A redirect anywhere else is not followed. The login is posted only to the
  sign-in page, in the sign-in form, never in a query and never after a redirect. Nothing
  is ever posted to the statement's part of the site: it signs in, reads and signs out.
- Each attempt records the day, what started it, the result, the step it stopped at, the
  HTTP status, the path and title of the last page and, for a failed step, the names of
  the form fields seen — never the login, a cookie, a query string or any figure.
- It runs only on a server where a login was saved. `AR_DAILY_READING=off` turns it off
  without removing the login. `AR_TEST_ORIGINS` points it at a made-up site for tests and
  is refused when `NODE_ENV=production`.
- Any signed-in user may save, replace or remove the login, as with every other setting
  (`users.role` authorizes nothing).

## Not proven against the real AR

Everything here was run against the made-up AR (`e2e/appium/fixtures/partnerkonnect-site.mjs`).
Taken from the repository and not yet tried on the real site: that it accepts a sign-in
from where the server lives and from a plain request without the page's scripts; how it
signs out (the server follows a "Log out" link or form if the portal shows one, and
otherwise drops its cookies); and that every box the page hides is hidden by the page's
own markup rather than by a separate stylesheet the server does not load.
