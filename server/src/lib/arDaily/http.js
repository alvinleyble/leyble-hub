// The daily reading's only way to the AR: plain page requests with the session's
// cookies, no browser. It can do exactly two things, and nothing else exists here:
//
//   get(url)                 open a page
//   postSignIn(url, fields)  submit the sign-in form, only to exactly the sign-in page
//                            on the sign-in address
//
// Every address, and every address a redirect points to, goes through the one rule in
// site.js first. A redirect anywhere else is not followed: it ends the reading as "the
// AR's page is not as expected". A redirect after a post is followed as a plain GET, so
// the login is never sent again after one (a 307/308, which would resend the form, is
// refused). Certificates are always checked (Node's fetch never skips them here).
//
// Nothing here logs. The cookie jar lives only in this object, for one reading; the
// record of an attempt takes `last` (status, path without query, page title), never a
// header, a cookie or a query.

const { pathOnly } = require('./site');

const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 8;
const MAX_BYTES = 5 * 1024 * 1024;
// A plain browser identity: the AR is an old ASP.NET site that may draw its pages
// differently for a client it does not recognise as a browser.
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

class ArConnectionError extends Error {
  /** `unsent`: the request never left this server (no connection was ever made). */
  constructor(reason, { unsent = false } = {}) {
    super(`The AR could not be reached (${reason})`);
    this.code = 'no_connection';
    this.reason = reason;
    this.unsent = unsent;
  }
}

class ArPageError extends Error {
  constructor(reason) {
    super(`The AR's page is not as expected (${reason})`);
    this.code = 'page';
    this.reason = reason;
  }
}

const titleOf = (html) => {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? m[1].replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, 100) : null;
};

function connectionReason(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  const code = err?.cause?.code || err?.code || '';
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(String(code))) return 'tls';
  return 'network';
}

// The failures that come before a single byte of the request could leave: the name not
// found, the connection refused or never made in time, the secure connection never set
// up. Anything else (a reset, a closed socket, this side's own timeout) may come after
// the request was sent, and is never counted as unsent.
const UNSENT_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);
function neverSent(err) {
  const cause = err?.cause;
  const code = String(cause?.code || '');
  if (UNSENT_CODES.has(code) || cause?.syscall === 'getaddrinfo' || cause?.syscall === 'connect') return true;
  return /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|HANDSHAKE|WRONG_VERSION_NUMBER/i.test(code);
}

// ── Cookies: one host, both ports (a cookie never cares about the port) ─────────

function createJar(host) {
  const cookies = new Map(); // `${name};${path}` → { name, value, path, secure, expires }
  return {
    take(setCookies, requestUrl) {
      const u = new URL(requestUrl);
      for (const line of setCookies) {
        const parts = String(line).split(';').map((s) => s.trim());
        const eq = parts[0].indexOf('=');
        if (eq <= 0) continue;
        const name = parts[0].slice(0, eq).trim();
        const value = parts[0].slice(eq + 1).trim();
        let path = '/';
        let secure = false;
        let expires = null;
        let foreign = false;
        for (const attr of parts.slice(1)) {
          const [k, ...rest] = attr.split('=');
          const key = k.trim().toLowerCase();
          const v = rest.join('=').trim();
          if (key === 'path' && v.startsWith('/')) path = v;
          else if (key === 'secure') secure = true;
          else if (key === 'max-age' && /^-?\d+$/.test(v)) expires = Date.now() + Number(v) * 1000;
          else if (key === 'expires' && expires === null) { const t = Date.parse(v); if (!Number.isNaN(t)) expires = t; }
          else if (key === 'domain') {
            const d = v.replace(/^\./, '').toLowerCase();
            if (d && host !== d && !host.endsWith(`.${d}`)) foreign = true;
          }
        }
        if (foreign || u.hostname.toLowerCase() !== host) continue;
        const k = `${name};${path}`;
        if (expires !== null && expires <= Date.now()) cookies.delete(k);
        else cookies.set(k, { name, value, path, secure, expires });
      }
    },
    header(url) {
      const u = new URL(url);
      if (u.hostname.toLowerCase() !== host) return '';
      const now = Date.now();
      const out = [];
      for (const [k, c] of cookies) {
        if (c.expires !== null && c.expires <= now) { cookies.delete(k); continue; }
        if (c.secure && u.protocol !== 'https:') continue;
        if (!(u.pathname === c.path || u.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`))) continue;
        out.push(`${c.name}=${c.value}`);
      }
      return out.join('; ');
    },
    clear() { cookies.clear(); },
    get size() { return cookies.size; },
  };
}

function setCookiesOf(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const one = res.headers.get('set-cookie');
  return one ? one.split(/,(?=\s*[A-Za-z0-9_.-]+=)/) : [];
}

async function readBody(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw new ArPageError('page too large');
  const m = /charset=([^;]+)/i.exec(res.headers.get('content-type') || '');
  try {
    return new TextDecoder(m ? m[1].trim() : 'utf-8').decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

/**
 * @param {object} site      site.js's site
 * @param {object} [o]
 * @param {Function} [o.fetch]  a fetch to use instead of the global one (tests)
 */
function createSession(site, { fetch: fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const jar = createJar(site.host);
  const session = {
    last: { status: null, path: null, title: null },
    requests: 0,
  };

  async function send(method, url, body, referer) {
    if (!site.isAllowed(url)) throw new ArPageError('an address outside the AR');
    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    const cookie = jar.header(url);
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      if (referer) headers.Referer = referer;
    }
    session.requests += 1;
    let res;
    try {
      res = await fetchImpl(url, {
        method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ArConnectionError(connectionReason(err), { unsent: neverSent(err) });
    }
    jar.take(setCookiesOf(res), url);
    return res;
  }

  // One request and the redirects after it. `first` is GET or a form post. Only the
  // first request's own failure can be unsent: by a redirect, it has already gone.
  async function go(method, url, body, referer) {
    let res = await send(method, url, body, referer);
    let at = url;
    let posted = method === 'POST';
    for (let hops = 0; res.status >= 300 && res.status < 400 && res.headers.get('location'); hops += 1) {
      if (hops >= MAX_REDIRECTS) throw new ArPageError('too many redirects');
      if (posted && (res.status === 307 || res.status === 308)) throw new ArPageError('a redirect that resends the form');
      const next = new URL(res.headers.get('location'), at).href;
      session.last = { status: res.status, path: pathOnly(at), title: null };
      // Not followed: the address is checked before anything is sent to it.
      if (!site.isAllowed(next)) throw new ArPageError('a redirect outside the AR');
      try { await res.arrayBuffer(); } catch { /* drained */ }
      try {
        res = await send('GET', next);
      } catch (err) {
        if (err instanceof ArConnectionError) err.unsent = false;
        throw err;
      }
      at = next;
      posted = false;
    }
    let html;
    try {
      html = await readBody(res);
    } catch (err) {
      if (err instanceof ArPageError) throw err;
      throw new ArConnectionError(connectionReason(err));
    }
    session.last = { status: res.status, path: pathOnly(at), title: titleOf(html) };
    return { status: res.status, url: at, html };
  }

  session.get = (url) => go('GET', url);

  session.postSignIn = (url, fields, referer) => {
    if (!site.isExactLoginPage(url)) throw new ArPageError('a sign-in form that posts elsewhere');
    return go('POST', url, new URLSearchParams(fields).toString(), referer);
  };

  session.forget = () => jar.clear();
  session.hasCookies = () => jar.size > 0;
  return session;
}

module.exports = { createSession, ArConnectionError, ArPageError, titleOf, USER_AGENT };
