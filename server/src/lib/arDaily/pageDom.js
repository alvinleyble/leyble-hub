// A fetched AR page as the page reader expects to find it.
//
// The phone runs the reader (client/src/pages/incoming/partnerkonnect/pageReader.js)
// inside a real browser page. The server has no browser, so it builds the page with
// jsdom and evaluates the very same script in it (readerScript, the same serialised
// source the phone evaluates). The page's own scripts never run (runScripts:
// 'outside-only'), nothing it links to is fetched, and nothing it prints is logged.
//
// What the reader leans on in a real page, made to behave the same here:
//   - `innerText`: jsdom has none, and its fallback `textContent` also counts text a page
//     hides. installInnerText gives elements a read-only innerText that leaves out what a
//     browser leaves out — anything under display: none, visibility: hidden text, script,
//     style, the contents of a text area or a list box — and, like a browser, falls back to
//     textContent for an element that is not rendered at all.
//   - computed style for a hidden box: jsdom's getComputedStyle applies the page's inline
//     styles and its in-page <style> rules. A stylesheet the page LINKS to is never
//     fetched, so a box hidden only by a linked stylesheet would read as shown; the AR's
//     hidden boxes are hidden by an inline style (the made-up pages copy that).
// The DOM never changes while it is read, so each element's style is worked out once.

const { JSDOM, VirtualConsole } = require('jsdom');
const { readerScript } = require('./client-copy/pageReader');

const NOT_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'HEAD']);
const BLOCK = new Set(['block', 'flex', 'grid', 'list-item', 'table', 'table-caption', 'flow-root',
  'table-row-group', 'table-header-group', 'table-footer-group']);

function installInnerText(window) {
  const styleCache = new WeakMap();
  const style = (el) => {
    let s = styleCache.get(el);
    if (!s) {
      const cs = window.getComputedStyle(el);
      s = { display: String(cs.display || '').toLowerCase(), visibility: String(cs.visibility || '').toLowerCase() };
      styleCache.set(el, s);
    }
    return s;
  };
  const renderedCache = new WeakMap();
  const rendered = (el) => {
    if (!el || el.nodeType !== 1) return true;
    if (renderedCache.has(el)) return renderedCache.get(el);
    const r = style(el).display !== 'none' && !NOT_TEXT.has(el.tagName) && rendered(el.parentElement);
    renderedCache.set(el, r);
    return r;
  };

  function walk(node, out) {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        const parent = child.parentElement;
        if (!parent || style(parent).visibility !== 'hidden') out.push(child.data.replace(/[ \t\n\r\f]+/g, ' '));
        continue;
      }
      if (child.nodeType !== 1) continue;
      if (NOT_TEXT.has(child.tagName)) continue;
      const { display } = style(child);
      if (display === 'none') continue;
      if (child.tagName === 'BR') { out.push('\n'); continue; }
      const block = BLOCK.has(display);
      if (block) out.push('\n');
      walk(child, out);
      if (display === 'table-cell') out.push('\t');
      else if (display === 'table-row' || block) out.push('\n');
    }
  }

  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {
    configurable: true,
    get() {
      if (!rendered(this)) return this.textContent;
      const out = [];
      walk(this, out);
      return out.join('').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
    },
  });
}

/** A page fetched from the AR, at its own address, ready to be read. Close it after. */
function pageFor(html, url) {
  const dom = new JSDOM(String(html), {
    url,
    contentType: 'text/html',
    runScripts: 'outside-only',
    virtualConsole: new VirtualConsole(),
  });
  installInnerText(dom.window);
  return dom;
}

/**
 * Run the page reader in the page, exactly as the phone does: the serialised script,
 * evaluated in the page, its answer as JSON. An error inside comes back as { error }.
 */
function readPage(html, url, specs) {
  const dom = pageFor(html, url);
  try {
    return JSON.parse(dom.window.eval(readerScript(specs)));
  } catch (err) {
    return { error: String(err && err.name ? err.name : 'error') };
  } finally {
    dom.window.close();
  }
}

module.exports = { pageFor, readPage, installInnerText };
