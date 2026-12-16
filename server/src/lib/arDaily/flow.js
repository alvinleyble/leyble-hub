// One daily reading of the AR, the way a person reads it through the app's AR screen
// (PartnerKonnectPlugin.java), and nothing more:
//
//   sign-in page  open /login.aspx; find the sign-in form the way the phone's fill does
//                 (the password box, the text box before it, the Submit)
//   sign-in       post that form, once, to exactly the sign-in page
//   portal home   where a sign-in lands; open its one link into the statement's part
//                 (/arssc_new/Default.aspx with the session's query), as the phone does
//   statement     open the statement (the Payment page)
//   reading       run the page reader on it; when it read, open the Offsetting Summary and
//                 read that too, as the phone does once a visit
//   sign-out      after every sign-in that worked, also when a later step failed
//
// The sign-in form is the only form it ever submits. Sign-out follows a plain "Log out"
// link with a GET; a page with no such link (a sign-out that is only a form) is left
// alone, and the session ends by dropping its cookies. It never presses the statement's
// ">>": a statement on more than one page is read as the phone reads it (the reader notes
// the control and the parse refuses it).
//
// Returns what happened; it stores nothing (job.js does, and is told through `beforePost`
// just before the sign-in is sent, so a reading cut off after it is never taken for one
// that never signed in). The login is used only to build the sign-in post's body and is
// never part of what is returned.

const { KIND, isSignedIn } = require('./site');
const { ArConnectionError, ArPageError } = require('./http');
const { pageFor, readPage } = require('./pageDom');
const { READER_SPECS, parseStatement, parseOffsetting } = require('./client-copy/partnerKonnect');

const STATEMENT_SPECS = { statement: READER_SPECS.statement };
const OFFSETTING_SPECS = { offsetting: READER_SPECS.offsetting };

// The phone's words for an Offsetting Summary it could not open (PartnerKonnectScreen.jsx).
const OFFSETTING_FAILURES = {
  'signed-out': 'The AR asked to sign in again',
  timeout: 'The AR took too long',
  network: 'The AR could not be reached',
  tls: 'The AR could not be opened safely',
};
const OFFSETTING_UNREAD = 'The Offsetting Summary could not be read';

// Stand-ins for the two boxes in the planned post, filled only when the body is built.
const USER = Symbol('user');
const PASSWORD = Symbol('password');

const LOGOUT_TEXT = /^(log\s*-?\s*out|sign\s*-?\s*out)$/i;
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const withoutQuery = (url) => { const u = new URL(url); u.search = ''; u.hash = ''; return u.href; };

/** The names (never the values) of the form fields on a page. */
function formFieldNames(html, url) {
  if (!html) return null;
  const dom = pageFor(html, url);
  try {
    const names = [];
    for (const el of dom.window.document.querySelectorAll('input, select, textarea, button')) {
      // A list's rows repeat the same fields (…$rpt_dtl$ctl01$…, $ctl02$…): kept once.
      const n = String(el.getAttribute('name') || el.getAttribute('id') || '').replace(/\$ctl\d+\$/g, '$ctl##$').slice(0, 80);
      if (n && !names.includes(n)) names.push(n);
      if (names.length >= 60) break;
    }
    return names;
  } finally {
    dom.window.close();
  }
}

const hasPasswordBox = (html, url) => {
  const dom = pageFor(html, url);
  try { return dom.window.document.querySelector('input[type=password]') !== null; } finally { dom.window.close(); }
};

/**
 * The sign-in form, found the way the phone's fill finds it. → { action, body(login) } or
 * null when the page is not the sign-in page the app knows.
 */
function signInForm(site, page) {
  const dom = pageFor(page.html, page.url);
  try {
    const doc = dom.window.document;
    const pw = doc.querySelector('input[type=password]');
    if (!pw || !pw.form) return null;
    const form = pw.form;
    if (String(form.getAttribute('method') || 'get').toLowerCase() !== 'post') return null;
    const action = new URL(form.getAttribute('action') || page.url, page.url).href;
    if (!site.isExactLoginPage(action)) return null;
    const inputs = [...form.querySelectorAll('input')];
    let userBox = null;
    for (const el of inputs) {
      if (el === pw) break;
      const t = String(el.type || 'text').toLowerCase();
      if (t === 'text' || t === 'email' || t === 'tel') userBox = el;
    }
    const buttons = [...form.querySelectorAll('input[type=submit],input[type=image],button[type=submit],button:not([type])')];
    let submit = buttons.find((b) => norm(b.value || b.getAttribute('alt') || b.textContent).toLowerCase() === 'submit') || null;
    if (!submit && buttons.length === 1) [submit] = buttons;
    if (!userBox || !submit) return null;

    // What a browser posts for this form when its Submit is pressed: every named control
    // that is not disabled, in order, the two boxes filled, and the button pressed.
    const plan = [];
    for (const el of form.elements) {
      const name = el.getAttribute('name');
      if (!name || el.disabled) continue;
      const tag = el.tagName;
      const type = String(el.type || '').toLowerCase();
      if (tag === 'INPUT') {
        if (el === userBox) { plan.push([name, USER]); continue; }
        if (el === pw) { plan.push([name, PASSWORD]); continue; }
        if (['submit', 'image', 'button', 'reset', 'file'].includes(type)) continue;
        if (type === 'password') { plan.push([name, '']); continue; }
        if ((type === 'checkbox' || type === 'radio') && !el.checked) continue;
        plan.push([name, (type === 'checkbox' || type === 'radio') ? (el.value || 'on') : el.value]);
      } else if (tag === 'SELECT') {
        for (const o of el.selectedOptions) plan.push([name, o.value]);
      } else if (tag === 'TEXTAREA') {
        plan.push([name, el.value]);
      }
    }
    const sname = submit.getAttribute('name');
    if (sname) {
      if (String(submit.type).toLowerCase() === 'image') {
        plan.push([`${sname}.x`, String(10 + Math.floor(Math.random() * 40))]);
        plan.push([`${sname}.y`, String(5 + Math.floor(Math.random() * 20))]);
      } else {
        plan.push([sname, submit.value || '']);
      }
    }
    return {
      action,
      body: (login) => plan.map(([n, v]) => [n, v === USER ? login.user : v === PASSWORD ? login.password : v]),
    };
  } finally {
    dom.window.close();
  }
}

/** The portal home's one link into the statement's part, as the phone's ENTRY_SCRIPT reads it. */
function entryHref(page) {
  const dom = pageFor(page.html, page.url);
  try {
    let found = null;
    for (const a of dom.window.document.querySelectorAll('a[href]')) {
      const h = String(a.href || '');
      const q = h.indexOf('?');
      const base = (q < 0 ? h : h.slice(0, q)).toLowerCase();
      if (base.endsWith('/arssc_new/default.aspx')) {
        if (found !== null && found !== h) return null;
        found = h;
      }
    }
    return found;
  } finally {
    dom.window.close();
  }
}

/**
 * The page's sign-out: a plain link on the AR whose text is a sign-out → its address;
 * null when it shows none. A script link (a form's postback, href="javascript:…") is
 * not a plain link and is never followed.
 */
function signOutOf(site, page) {
  if (!page) return null;
  const dom = pageFor(page.html, page.url);
  try {
    for (const a of dom.window.document.querySelectorAll('a[href]')) {
      const label = norm(a.textContent) || norm([...a.querySelectorAll('img')].map((i) => i.getAttribute('alt')).join(' '));
      if (!LOGOUT_TEXT.test(label)) continue;
      const raw = a.getAttribute('href') || '';
      // A link to this same page (href="#") signs nothing out.
      if (/^\s*(javascript:|#)/i.test(raw) || !raw.trim()) continue;
      const href = new URL(raw, page.url).href;
      if (withoutQuery(href) === withoutQuery(page.url)) continue;
      if (site.isAllowed(href)) return href;
    }
    return null;
  } finally {
    dom.window.close();
  }
}

async function signOut(site, http, pages) {
  for (const page of pages) {
    const href = signOutOf(site, page);
    if (!href) continue;
    try {
      const after = await http.get(href);
      return after.status < 400 && !isSignedIn(site.kindOf(after.url));
    } catch {
      return false;
    }
  }
  return false;
}

async function readOffsetting(site, http) {
  let page;
  try {
    page = await http.get(site.offsettingUrl());
  } catch (err) {
    const reason = err instanceof ArConnectionError ? err.reason : null;
    return { outcome: 'failed', records: [], total_records: null, failure_reason: OFFSETTING_FAILURES[reason] || OFFSETTING_UNREAD };
  }
  const kind = site.kindOf(page.url);
  if (kind === KIND.LOGIN || kind === KIND.SESSION_EXPIRED) {
    return { outcome: 'failed', records: [], total_records: null, failure_reason: OFFSETTING_FAILURES['signed-out'] };
  }
  if (kind !== KIND.OFFSETTING || page.status >= 400) {
    return { outcome: 'failed', records: [], total_records: null, failure_reason: OFFSETTING_UNREAD };
  }
  return parseOffsetting(readPage(page.html, page.url, OFFSETTING_SPECS));
}

/**
 * @param {object} o
 * @param {object} o.site    site.js's site
 * @param {object} o.http    http.js's session for this one reading
 * @param {{user:string,password:string}} o.login
 * @param {Function} [o.beforePost]  awaited right before the sign-in post is sent; when
 *   it fails, nothing is posted
 * @returns {Promise<{ result, step, posted, signedIn, signedOut, record: {http_status, last_path, page_title, form_fields}, statement?, offsetting? }>}
 *   result: 'read' | 'page' | 'no_connection' | 'refused' | 'unclear'
 */
async function readTheAr({ site, http, login, beforePost }) {
  let step = 'sign-in page';
  let posted = false;
  let signedIn = false;
  let lastPage = null;
  const signOutPages = [];
  const out = { result: null, step, posted: false, signedIn: false, signedOut: null, record: null };

  const fail = (result) => {
    out.result = result;
    out.step = step;
    out.record = {
      http_status: http.last.status,
      last_path: http.last.path,
      page_title: http.last.title,
      form_fields: lastPage ? formFieldNames(lastPage.html, lastPage.url) : null,
    };
  };

  try {
    const loginPage = await http.get(site.loginUrl());
    lastPage = loginPage;
    if (site.kindOf(loginPage.url) !== KIND.LOGIN || loginPage.status >= 400) throw new ArPageError('no sign-in page');
    const form = signInForm(site, loginPage);
    if (!form) throw new ArPageError('no sign-in form');

    step = 'sign-in';
    if (beforePost) await beforePost();
    posted = true;
    let answer;
    try {
      answer = await http.postSignIn(form.action, form.body(login), withoutQuery(loginPage.url));
    } catch (err) {
      // No connection was ever made: the login never left this server.
      if (err instanceof ArConnectionError && err.unsent) posted = false;
      throw err;
    }
    lastPage = answer;
    const kind = site.kindOf(answer.url);
    if (answer.status < 400 && isSignedIn(kind)) {
      signedIn = true;
    } else if (kind === KIND.LOGIN && answer.status < 400 && hasPasswordBox(answer.html, answer.url)) {
      fail('refused');
      return out;
    } else {
      fail('unclear');
      return out;
    }

    step = 'portal home';
    if (kind === KIND.PORTAL_HOME) {
      signOutPages.push(answer);
      const href = entryHref(answer);
      if (href && site.isAppEntry(href)) {
        const entered = await http.get(href);
        lastPage = entered;
        // Where the link lands is checked, not how that page answers: the phone goes on
        // to the statement from any signed-in page it lands on short of a server error
        // (PartnerKonnectPlugin's onReceivedHttpError), and so does this. The real AR's
        // landing page (meps_ar_acct_payable_blnk.aspx) answers 403 to a request with no
        // Referer, which neither the phone's loadUrl nor this sends; the session is made
        // by the link itself, and the statement next is the check.
        if (!isSignedIn(site.kindOf(entered.url)) || entered.status >= 500) throw new ArPageError('the way in did not open');
        signOutPages.push(entered);
      }
    } else {
      signOutPages.push(answer);
    }

    step = 'statement';
    const st = await http.get(site.statementUrl());
    lastPage = st;
    if (site.kindOf(st.url) !== KIND.STATEMENT || st.status >= 400) throw new ArPageError('no statement');

    step = 'reading';
    const statement = parseStatement(readPage(st.html, st.url, STATEMENT_SPECS));
    out.statement = statement;
    if (!statement.ok) {
      fail('page');
      return out;
    }
    out.offsetting = await readOffsetting(site, http);
    out.result = 'read';
    out.step = 'reading';
    out.record = { http_status: http.last.status, last_path: http.last.path, page_title: http.last.title, form_fields: null };
    return out;
  } catch (err) {
    if (err instanceof ArConnectionError) fail('no_connection');
    // After the post and before a clear sign-in, an answer that went wrong (a redirect
    // out of the AR, a page too large) cannot be told from a refusal.
    else if (posted && !signedIn) fail('unclear');
    else fail('page');
    return out;
  } finally {
    out.posted = posted;
    out.signedIn = signedIn;
    if (signedIn) {
      out.signedOut = await signOut(site, http, signOutPages);
      if (out.result === 'read') out.step = 'sign-out';
    }
    http.forget();
  }
}

module.exports = { readTheAr, signInForm, entryHref, signOutOf, formFieldNames };
