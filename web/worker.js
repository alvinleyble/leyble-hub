// The Leyble Hub website (ADR 0027): one Cloudflare Worker per address. It serves the
// client's website build (client/dist, built with VITE_WEBSITE=on) and forwards /api/* to
// the Hub's server, so the browser sees one origin and the server's HTTP-only cookie
// sign-in works unchanged. wrangler.jsonc sets the server's address (API_ORIGIN) per
// address: hub-staging.leyblestore.com → the staging server.
//
// Every request runs through here first (run_worker_first: true), so the browser
// protections below go on every response — the page, its files, the single-page
// fallback and the API's answers alike — from this one place.

import { forwardToApi, isApiPath, withSecurityHeaders } from './forwarder.js';

// Export only the handler: the Workers runtime refuses to start an entry module with any
// other export (forwarder.js holds the rest).
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (isApiPath(pathname)) return forwardToApi(request, env);
    // Everything else is the app: its files, or index.html for any other address
    // (not_found_handling: single-page-application), so a reload on /orders still opens.
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
