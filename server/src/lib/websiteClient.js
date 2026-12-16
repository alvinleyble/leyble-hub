// The website (ADR 0027): the same client the Android app runs, built with VITE_WEBSITE=on
// and served by Cloudflare at the addresses below. The site forwards /api/* to this
// server (web/worker.js), so the browser sees one origin and the HTTP-only cookie sign-in
// works unchanged.

// The website's own addresses. A browser sends one of them as Origin on the website's
// writes (and the forwarder passes it on), so they sit on the server's allow-list in code
// rather than in a hosting setting. Both on every server: the staging site forwards only
// to the staging server and the production site only to production, so neither ever
// reaches the other.
const WEBSITE_ORIGINS = Object.freeze([
  'https://hub.leyblestore.com',
  'https://hub-staging.leyblestore.com',
]);

// The header the forwarder sets on every request it passes on, overwriting any copy the
// browser sent. The Android build never sends it.
const WEBSITE_CLIENT_HEADER = 'x-leyble-client';
const WEBSITE_CLIENT_VALUE = 'website';

// A request from the website: marked by the forwarder, and signed in by the cookie alone.
// The website keeps no token in the page, so it never sends Authorization; the Android
// app signs in only with Authorization: Bearer. A request carrying a Bearer token is
// therefore never read as the website's, whatever else it carries.
function isWebsiteRequest(req) {
  return req.headers[WEBSITE_CLIENT_HEADER] === WEBSITE_CLIENT_VALUE && !req.headers.authorization;
}

module.exports = {
  WEBSITE_ORIGINS,
  WEBSITE_CLIENT_HEADER,
  WEBSITE_CLIENT_VALUE,
  isWebsiteRequest,
};
