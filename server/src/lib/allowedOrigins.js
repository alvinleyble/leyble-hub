const { WEBSITE_ORIGINS } = require('./websiteClient');

// Allowed origins. This is an API-only service: it serves no pages. Its clients are the
// Android APK and the website (ADR 0027). The native Capacitor WebView fetches
// cross-origin to the API and sends Origin: https://localhost (androidScheme: https), so
// that origin is required. The website is served by Cloudflare, which forwards /api/* to
// this server with the browser's own Origin (lib/websiteClient.js), so its two addresses
// are listed in code. http://localhost:5173 is for local browser dev only.
// Additional dev-only origins (e.g. LAN/Tailscale IPs or alternate ports like 5174)
// can be configured via DEV_CORS_EXTRA_ORIGINS (comma-separated).
//
// Render's staging environment sets NODE_ENV=production (it deploys the same way
// production does), so DEV_CORS_EXTRA_ORIGINS never applies there. A debug Android build
// (androidScheme: "http", used for on-device/Appium testing — see e2e/appium/README.md)
// sends Origin: http://localhost, which isn't in the production-shaped allow-list either.
// STAGING_CORS_EXTRA_ORIGINS is a separate, unconditional (not NODE_ENV-gated) extension
// point for exactly that origin — set ONLY on the staging Render service, never on
// production, so production's CORS surface is untouched regardless of NODE_ENV.

function list(value) {
  return value ? value.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function allowedOrigins(env = process.env) {
  const production = env.NODE_ENV === 'production';
  return [
    'http://localhost:5173',
    'http://localhost:5174',
    'https://localhost',
    'capacitor://localhost',
    'http://100.96.45.91:5173',
    ...WEBSITE_ORIGINS,
    ...(production ? [] : list(env.DEV_CORS_EXTRA_ORIGINS)),
    ...list(env.STAGING_CORS_EXTRA_ORIGINS),
  ];
}

// The `origin` option for the cors middleware.
function corsOrigin(env = process.env) {
  const allowed = allowedOrigins(env);
  const production = env.NODE_ENV === 'production';
  return function origin(requestOrigin, cb) {
    // No origin = same-origin / non-browser clients (e.g. native fetch); allow.
    if (!requestOrigin || allowed.includes(requestOrigin)) return cb(null, true);
    // Outside production, also allow any :5173 origin (e.g. a LAN/Tailscale IP)
    // so `npm run dev` can be reached from another device — a tablet doing a
    // live review of the app over the network, for instance — during local dev.
    if (!production && /^https?:\/\/[^/]+:5173$/.test(requestOrigin)) {
      return cb(null, true);
    }
    cb(new Error(`Origin not allowed by CORS: ${requestOrigin}`));
  };
}

module.exports = { allowedOrigins, corsOrigin };
