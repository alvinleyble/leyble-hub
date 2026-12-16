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
  Offsetting Summary once, and sign-out. The sign-in form is the only form the server
  ever submits: sign-out follows a plain "Log out" link with a GET, and when the page
  shows no such link the session ends by dropping its cookies. The statement is read with the same page reader
  the phone runs inside the AR's page; the server runs a generated copy of it
  (`client-copy/`, written by `copyClientReader.js`) and a test fails the moment the copy
  and the client file differ. The reading is saved through the same path as a phone's,
  marked as read by the server.
- **One try.** One sign-in a day and no retry. A refused login is forgotten and stops
  the job until a person types it again in Settings. After the login was posted,
  anything but a clear sign-in (an answer that cannot be told from a refusal, or no
  answer) stops the job the same way, and so does a saved login that can no longer be
  read, which is forgotten. An attempt records that it reached the sign-in just before
  the post, so one cut off from then on (the server stopped mid-reading, or recording the
  outcome failed) is later taken as no answer and stops the job too; one cut off before
  it did not run. A failure before the post (no connection, a sign-in page
  that is not as expected) leaves the job running for the next weekday. A post whose
  connection was never made (the name not found, the connection refused or not made in
  time, the secure connection never set up) never sent the login, so it counts as before
  the post; any failure once the request may have left counts as after it.
- **A failed day** is shown in the Needs Attention details as one line, by kind: no
  connection to the AR; the AR refused the password; the AR's page was not as expected;
  the daily reading did not run; or the saved login could not be read. Only the latest
  failure, its day and its kind, and gone after a later reading by the server. While the
  job has stopped itself, the line says so instead, with the cause in a few words, and
  asks for the AR login to be typed again in Settings; it never reads as a plain failure
  while nothing will run again. The status light turns red for it only while the device
  is online: offline, the light stays orange as before. Behind Settings > Show
  everything, like the rest of Incoming Supplies.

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
  sign-in page, in the sign-in form, never in a query and never after a redirect. The
  sign-in form is the only form the server ever submits: it signs in, reads and signs
  out.
- Each attempt records the day, what started it, the result, the step it stopped at, the
  HTTP status, the path and title of the last page and, for a failed step, the names of
  the form fields seen — never the login, a cookie, a query string or any figure.
- It runs only on a server where a login was saved; Remove in Settings is the way to
  stop it, offered whenever a login is saved or the reading has stopped, and it takes the
  Needs Attention line away. `AR_TEST_ORIGINS` points it at a made-up site for tests and
  is refused when `NODE_ENV=production`: a server whose setting is refused takes no
  login.
- Any signed-in user may save, replace or remove the login, as with every other setting
  (`users.role` authorizes nothing).

## Not proven against the real AR

Everything here was first run against the made-up AR (`e2e/appium/fixtures/partnerkonnect-site.mjs`).
The first attempt on the real AR (a login saved in Settings) showed three things. The
AR accepts the server's sign-in, a plain request without the page's scripts, from where
the server lives. The page the portal home's link lands on
(`meps_ar_acct_payable_blnk.aspx`) answers 403 to a request with no Referer, signed in
or not; the phone's screen sends none either and goes on to the statement, and the
server now does the same instead of stopping there. And the portal signs out only
through a form (a postback, on the portal home and in the statement's part), so the
server's session on the AR is left to expire, as the phone's is when its screen drops its
cookies. Not yet tried on the real site: the statement read by the server, and that every
box the page hides is hidden by the page's own markup rather than by a separate
stylesheet the server does not load.
