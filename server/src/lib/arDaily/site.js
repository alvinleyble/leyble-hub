// Where the AR (PartnerKonnect) is, and the one rule for which addresses the server's
// daily reading may ever request. The server-side twin of the phone's PortalSite.java,
// whose header is the repository's knowledge of the real site:
//
//   the sign-in page   https://partnerkonnect.ccbp.com.ph:1007/login.aspx (it redirects
//                      to /login, where the form is shown and posted back to)
//   the portal home    /Default on that same address, where a sign-in lands
//   the statement      https://partnerkonnect.ccbp.com.ph/arssc_new/ (port 443), entered
//                      only through the portal home's link to /arssc_new/Default.aspx
//                      with the session's own query
//
// Only https, that host, and ports 1007 and 443. Anything else is never requested: a
// redirect to it ends the reading as "the AR's page is not as expected".
//
// A made-up copy for tests and device runs is the server setting AR_TEST_ORIGINS (the
// sign-in origin and the statement's origin, comma-separated, one host). It is refused
// when NODE_ENV=production, the way the stand-in second reader is, so a production
// server only ever knows the real address.

const REAL_LOGIN_ORIGIN = 'https://partnerkonnect.ccbp.com.ph:1007';
const REAL_APP_ORIGIN = 'https://partnerkonnect.ccbp.com.ph';

const LOGIN_PATHS = new Set(['/login.aspx', '/login']);
const APP_PATH = '/arssc_new/';
const STATEMENT_PAGE = 'meps_ar_payment.aspx';
const OFFSETTING_PAGE = 'meps_ar_offsetting_summ.aspx';
const SESSION_EXPIRED = new Set(['sessionexpired.aspx', 'sessionexpired']);
const PORTAL_HOME_PATHS = new Set(['/default', '/default.aspx']);
const APP_ENTRY_PAGE = 'default.aspx';

const KIND = {
  LOGIN: 'login',
  SESSION_EXPIRED: 'session_expired',
  PORTAL_HOME: 'portal_home',
  STATEMENT: 'statement',
  OFFSETTING: 'offsetting',
  SIGNED_IN: 'signed_in',
  OTHER: 'other',
  NOT_ALLOWED: 'not_allowed',
};

function parse(url, base) {
  let u;
  try {
    u = base === undefined ? new URL(String(url)) : new URL(String(url), base);
  } catch {
    return null;
  }
  const scheme = u.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'https' && scheme !== 'http') return null;
  // "https://partnerkonnect.ccbp.com.ph@elsewhere/" is elsewhere.
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host) return null;
  const port = u.port ? Number(u.port) : (scheme === 'https' ? 443 : 80);
  return { scheme, host, port, path: (u.pathname || '/').toLowerCase(), href: u.href };
}

const originKey = (p) => `${p.scheme}://${p.host}:${p.port}`;

function makeOrigin(text) {
  const p = parse(text);
  if (!p || p.path !== '/' ) return null;
  return p;
}

function originString(o) {
  const dflt = (o.scheme === 'https' && o.port === 443) || (o.scheme === 'http' && o.port === 80);
  return `${o.scheme}://${o.host}${dflt ? '' : `:${o.port}`}`;
}

function createSite(loginOrigin, appOrigin) {
  const login = makeOrigin(loginOrigin);
  const app = makeOrigin(appOrigin);
  if (!login || !app || login.host !== app.host) throw new Error('The AR site needs two origins on one host');
  const loginKey = originKey(login);
  const appKey = originKey(app);

  const onLogin = (p) => originKey(p) === loginKey;
  const onApp = (p) => originKey(p) === appKey;

  const site = {
    isTest: originString(login) !== REAL_LOGIN_ORIGIN || originString(app) !== REAL_APP_ORIGIN,
    host: login.host,
    loginOrigin: originString(login),
    appOrigin: originString(app),
    loginUrl: () => `${originString(login)}/login.aspx`,
    statementUrl: () => `${originString(app)}${APP_PATH}${STATEMENT_PAGE}`,
    offsettingUrl: () => `${originString(app)}${APP_PATH}${OFFSETTING_PAGE}`,

    /** May the server request this address? Only the site's two origins, nothing else. */
    isAllowed(url) {
      const p = parse(url);
      return Boolean(p && (onLogin(p) || onApp(p)));
    },

    /** Exactly the sign-in page, on the sign-in origin: the only address a login is posted to. */
    isExactLoginPage(url) {
      const p = parse(url);
      return Boolean(p && onLogin(p) && LOGIN_PATHS.has(p.path));
    },

    /** The statement's part of the site: nothing is ever posted there. */
    isStatementPart(url) {
      const p = parse(url);
      return Boolean(p && onApp(p) && p.path.startsWith(APP_PATH));
    },

    /** The portal home's way into the statement's part: /arssc_new/Default.aspx. */
    isAppEntry(url) {
      const p = parse(url);
      return Boolean(p && onApp(p) && p.path === `${APP_PATH}${APP_ENTRY_PAGE}`);
    },

    kindOf(url) {
      const p = parse(url);
      if (!p || !(onLogin(p) || onApp(p))) return KIND.NOT_ALLOWED;
      if (onLogin(p) && LOGIN_PATHS.has(p.path)) return KIND.LOGIN;
      const last = p.path.slice(p.path.lastIndexOf('/') + 1);
      if (SESSION_EXPIRED.has(last)) return KIND.SESSION_EXPIRED;
      if (onLogin(p) && PORTAL_HOME_PATHS.has(p.path)) return KIND.PORTAL_HOME;
      if (!onApp(p) || !p.path.startsWith(APP_PATH)) return KIND.OTHER;
      if (LOGIN_PATHS.has(`/${last}`)) return KIND.LOGIN;
      if (last === STATEMENT_PAGE) return KIND.STATEMENT;
      if (last === OFFSETTING_PAGE) return KIND.OFFSETTING;
      // A page asking for a new password is not a signed-in page.
      if (last.includes('password') || last.includes('pwd')) return KIND.OTHER;
      return KIND.SIGNED_IN;
    },
  };
  return site;
}

const isSignedIn = (kind) => kind === KIND.PORTAL_HOME || kind === KIND.STATEMENT
  || kind === KIND.OFFSETTING || kind === KIND.SIGNED_IN;

function realSite() {
  return createSite(REAL_LOGIN_ORIGIN, REAL_APP_ORIGIN);
}

/**
 * The site this server reads: the made-up one when AR_TEST_ORIGINS is set outside
 * production, the real one otherwise. A production server given AR_TEST_ORIGINS throws:
 * it is a setting for tests only, and a server that silently ignored it would read the
 * real AR where the person meant a made-up one.
 */
function siteFromEnv(env = process.env) {
  const test = String(env.AR_TEST_ORIGINS || '').trim();
  if (!test) return realSite();
  if (env.NODE_ENV === 'production') {
    throw new Error('AR_TEST_ORIGINS is refused when NODE_ENV=production');
  }
  const [loginOrigin, appOrigin] = test.split(',').map((s) => s.trim());
  return createSite(loginOrigin, appOrigin);
}

/** The path of an address without its query or fragment, for the record of an attempt. */
function pathOnly(url) {
  const p = parse(url);
  return p ? new URL(p.href).pathname.slice(0, 200) : null;
}

module.exports = {
  KIND, REAL_LOGIN_ORIGIN, REAL_APP_ORIGIN, createSite, realSite, siteFromEnv, isSignedIn, pathOnly, parseUrl: parse,
};
