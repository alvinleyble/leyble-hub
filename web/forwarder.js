// What the website's Worker (worker.js) does, kept apart from it: a Worker's entry module
// may export only its handler — the Workers runtime reads every other export as an
// entrypoint and refuses to start — so the parts the tests reach for live here.

// The mark the server reads as "the website" (server/src/lib/websiteClient.js): its own
// version rule, and never a station.
export const WEBSITE_CLIENT_HEADER = 'X-Leyble-Client';
export const WEBSITE_CLIENT_VALUE = 'website';

// The page is the app's own code only: scripts and connections to this address alone,
// no framing by anyone. Styles allow inline because the browser print window
// (receiptTemplate.js) writes its own <style> into a window that inherits this policy;
// images allow data: and blob: for photos shown from memory.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  // Older browsers' form of frame-ancestors 'none'.
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  // The serial port is the test print's way to the printer (Settings > Printer); this
  // page may use it, nothing it embeds may. The rest are never needed.
  'Permissions-Policy': 'serial=(self), camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), hid=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
});

// Request headers that never go on to the server. Authorization: the website signs in by
// cookie alone (it keeps no token in the page), so the server's website rule holds by
// construction. Cf-Access-Jwt-Assertion: the Cloudflare Access gate's own proof, which is
// the gate's business, not the Hub's.
const DROPPED_REQUEST_HEADERS = ['authorization', 'cf-access-jwt-assertion'];

// The Access gate's own cookie, kept out of what the server receives for the same reason.
const ACCESS_COOKIE = 'CF_Authorization';

export function withSecurityHeaders(response) {
  const res = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.headers.set(name, value);
  // The page itself is always fetched fresh, so a reload always gets the build that is
  // live now (the server's website rule leans on this). Hashed files under /assets keep
  // their normal caching.
  if ((res.headers.get('Content-Type') || '').includes('text/html')) {
    res.headers.set('Cache-Control', 'no-cache');
  }
  return res;
}

function withoutAccessCookie(cookieHeader) {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${ACCESS_COOKIE}=`))
    .join('; ');
}

// The code on the forwarder's own answer when the Hub's server could not be reached.
export const HUB_UNREACHABLE = 'hub_unreachable';

function jsonError(status, error, code) {
  return withSecurityHeaders(new Response(JSON.stringify(code ? { error, code } : { error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
}

export function isApiPath(pathname) {
  return pathname === '/api' || pathname.startsWith('/api/');
}

// Passes one request on to the Hub's server: same method, path, query, body and cookie,
// with the website's mark set (overwriting any copy the browser sent). The server's
// answer comes back as it is — its status, its JSON and its Set-Cookie — with the browser
// protections added.
export async function forwardToApi(request, env, { fetchImpl = fetch } = {}) {
  const apiOrigin = String(env?.API_ORIGIN || '').replace(/\/+$/, '');
  if (!apiOrigin) {
    return jsonError(500, 'This website is not set up yet: it does not know the Hub server\'s address.');
  }

  const incoming = new URL(request.url);
  const target = `${apiOrigin}${incoming.pathname}${incoming.search}`;

  const headers = new Headers(request.headers);
  for (const name of DROPPED_REQUEST_HEADERS) headers.delete(name);
  const cookie = headers.get('Cookie');
  if (cookie !== null) {
    const kept = withoutAccessCookie(cookie);
    if (kept) headers.set('Cookie', kept); else headers.delete('Cookie');
  }
  headers.set(WEBSITE_CLIENT_HEADER, WEBSITE_CLIENT_VALUE);

  const hasBody = !['GET', 'HEAD'].includes(request.method.toUpperCase());
  let upstream;
  try {
    upstream = await fetchImpl(target, {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: 'manual',
      // Lets a streamed body through outside Workers (Node's fetch asks for it).
      ...(hasBody ? { duplex: 'half' } : {}),
    });
  } catch {
    // The request never got to the Hub's server. The code lets the page say so as it
    // says a lost connection: nothing was saved (ADR 0027 #9).
    return jsonError(502, 'The Hub server did not answer. Try again in a minute.', HUB_UNREACHABLE);
  }
  return withSecurityHeaders(upstream);
}
