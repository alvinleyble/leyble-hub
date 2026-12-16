// The website build's one switch (ADR 0027).
//
// The same client is built three ways: the Android app (Capacitor), the plain developer
// preview (`npm run dev`), and the website served at hub-staging.leyblestore.com (later
// hub.leyblestore.com) through Cloudflare. Only the website build sets this:
//
//   VITE_WEBSITE=on npm run build      # what web/ builds on Cloudflare
//   npm run build                       # the Android build: off
//   npm run dev                         # the developer preview: off
//
// Build-time, like V25_OFFLINE_CORE in features.js, so the Android build cannot reach any
// of the website's paths: with the switch off every branch below reads exactly as before.
//
// What it changes, and nothing else:
//   - requests go to the page's own address (/api/v1), which the site forwards to the
//     Hub's server, whatever VITE_API_URL a .env file holds;
//   - the browser holds no token: the sign-in rides on the server's HTTP-only cookie;
//   - no sign-up (sign-in only);
//   - never a station: no POST /stations/register, no device letter, no receipt number,
//     and no "+ New Order";
//   - the version check is the server's website rule, not the Android build number;
//   - Settings' printer part offers a test print over the browser's serial port.
//
// Functions that branch on it take an explicit `website` argument defaulting to this
// value, because the test loader stubs import.meta.env to {} (the switch reads off there)
// — the same pattern features.js's callers use for V25_OFFLINE_CORE.

function readFlag(name) {
  const raw = (import.meta.env && import.meta.env[name]) ?? '';
  return String(raw).toLowerCase() === 'on';
}

export const WEBSITE = readFlag('VITE_WEBSITE');

// Worded for the owners. Shown if anything on the website ever reaches for a receipt
// number (a draft's Save, for instance): orders are made on the tablets.
export const WEBSITE_NO_ORDERS_MESSAGE =
  'Orders are made on the tablets. The website can look at orders and change them, but not make new ones.';
