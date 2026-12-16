// GENERATED from client/src/pages/incoming/partnerkonnect/pageReader.js by server/src/lib/arDaily/copyClientReader.js.
// Do not edit: change the client file and run that script. A test fails when they differ.
// The page reader: the one piece of the app's code that runs inside a PartnerKonnect
// page. The native screen (PartnerKonnectPlugin.java) evaluates it in the open page,
// only while that page is on PartnerKonnect's own address, and hands back what it
// returns. There is no JavaScript bridge the page could call.
//
// It ONLY READS. No clicks, no ticks, no typing, no form changes, no events, no style or
// content changes: nothing here assigns to the page, calls a method that changes it, or
// keeps a reference to it after returning. Each table is found by its header texts,
// never by element ids or position; a cell gives its visible text, and the value of the
// box inside it when it holds a box the page shows (a hidden one is skipped).
//
// A row's checkbox gives two things, both only looked at: that it is there (it tells
// document rows from other rows), and whether it is LOCKED — greyed out, so the row can
// no longer be ticked for a payment: the AR locks a bill that is paid, or that was ticked
// for a payment still on its way. Locked is the box's own `disabled` (property or
// attribute) or `aria-disabled="true"`, a wrapper in the row carrying either (ASP.NET
// draws a locked box as <span disabled="disabled"><input … disabled="disabled"></span>),
// or a disabled fieldset around it. A row with no checkbox gives `locked: null`, never a
// guess. Whether a box is TICKED is never read: that is the owner's choice in progress on
// the page, not something the AR states.
//
// PartnerKonnect draws each list as a header-only table followed by a separate table of
// rows with the same columns (the statement's rows sit in a scrolling box, its totals in a
// third table of their own). The rows are taken from the header's own table when it has
// any, otherwise from the first table after it whose rows are as wide as the header row.
// Whether a ">>" (next page) control can be pressed is noted, never pressed.
//
// `readPartnerKonnectPage` is serialised with Function.prototype.toString and run in the
// page, so it must stay self-contained: no imports, no names from outside its own body.
// client/test/partnerkonnect-reader.test.mjs runs it that way against made-up pages.

/* eslint-disable no-var */
function readPartnerKonnectPage(doc, specs) {
  var MAX_ROWS = 600;
  var MAX_CELL = 200;
  var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
  var key = function (s) { return norm(s).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var visible = function (el) {
    var t = typeof el.innerText === 'string' ? el.innerText : el.textContent;
    return norm(t).slice(0, MAX_CELL);
  };
  // A box the page hides (display: none) is not what the cell shows: PartnerKonnect
  // keeps an unformatted copy of the Invoice Amount in one, beside the figure it shows.
  var hiddenBox = function (box) {
    if (box.style && String(box.style.display).toLowerCase() === 'none') return true;
    var view = doc.defaultView;
    if (view && view.getComputedStyle) {
      var cs = view.getComputedStyle(box);
      if (cs && String(cs.display).toLowerCase() === 'none') return true;
    }
    return false;
  };
  var boxValue = function (cell) {
    var boxes = cell.querySelectorAll('input, textarea');
    for (var i = 0; i < boxes.length; i++) {
      var type = String(boxes[i].type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio' || type === 'hidden' || type === 'submit'
          || type === 'button' || type === 'image' || type === 'password') continue;
      if (hiddenBox(boxes[i])) continue;
      return norm(boxes[i].value).slice(0, MAX_CELL);
    }
    return null;
  };
  // A header row's texts, each repeated over the columns it spans, so a column index
  // from the header row lands on the same cell in every row (see cellAt).
  var expand = function (row) {
    var out = [];
    for (var i = 0; i < row.cells.length; i++) {
      var span = Math.max(1, Math.min(20, Number(row.cells[i].colSpan) || 1));
      var text = visible(row.cells[i]);
      for (var s = 0; s < span; s++) out.push(text);
    }
    return out;
  };
  // The cell standing in column `col`, counting each cell over the columns it spans.
  var cellAt = function (row, col) {
    var pos = 0;
    for (var i = 0; i < row.cells.length; i++) {
      var span = Math.max(1, Math.min(20, Number(row.cells[i].colSpan) || 1));
      if (col < pos + span) return { text: visible(row.cells[i]), input: boxValue(row.cells[i]) };
      pos += span;
    }
    return { text: '', input: null };
  };
  var width = function (row) {
    var w = 0;
    for (var i = 0; i < row.cells.length; i++) w += Math.max(1, Math.min(20, Number(row.cells[i].colSpan) || 1));
    return w;
  };
  var marksLocked = function (el) {
    if (el.getAttribute('disabled') !== null) return true;
    return String(el.getAttribute('aria-disabled') || '').toLowerCase() === 'true';
  };
  // Whether a row's checkbox is locked (see the top of this file). Only attributes and
  // properties are looked at; nothing is set, focused or pressed.
  var isLocked = function (box, row) {
    if (box.disabled === true || marksLocked(box)) return true;
    try {
      if (typeof box.matches === 'function' && box.matches(':disabled')) return true;
    } catch (e) { /* a page without :disabled: the checks around it still answer */ }
    var inRow = true;
    for (var el = box.parentElement; el; el = el.parentElement) {
      if (inRow && marksLocked(el)) return true;
      if (String(el.tagName || '').toUpperCase() === 'FIELDSET' && el.getAttribute('disabled') !== null) return true;
      if (el === row) inRow = false;
    }
    return false;
  };
  var readRow = function (row, at) {
    // Only the wanted columns leave the page, in the order asked for. Anything else in
    // the row (the Payment Amount) is never read.
    var picked = [];
    for (var c = 0; c < at.length; c++) picked.push(cellAt(row, at[c]));
    var links = row.querySelectorAll('a');
    var linkTexts = [];
    for (var l = 0; l < links.length && l < 50; l++) linkTexts.push(norm(links[l].textContent).slice(0, 20));
    var box = row.querySelector('input[type="checkbox"], input[type="CHECKBOX"]');
    return {
      cells: picked,
      checkbox: box !== null,
      locked: box === null ? null : isLocked(box, row),
      links: linkTexts,
    };
  };
  var contains = function (a, b) { return a !== b && a.contains(b); };
  var findTable = function (wanted) {
    var want = wanted.map(key);
    var tables = doc.querySelectorAll('table');
    for (var t = 0; t < tables.length; t++) {
      var rows = tables[t].rows;
      // `rows` is this table's own rows only, never a nested table's: a layout table
      // around the whole page never matches, because no single cell of it IS a header.
      for (var r = 0; r < rows.length && r < 10; r++) {
        var headers = expand(rows[r]);
        var keys = headers.map(key);
        var at = [];
        for (var w = 0; w < want.length; w++) at.push(keys.indexOf(want[w]));
        if (at.indexOf(-1) >= 0) continue;
        var cols = headers.length;
        // PartnerKonnect draws its lists as a header-only table followed by a table of
        // rows (in a scrolling box), with the same columns. The rows are the header
        // table's own when it has any; otherwise the first table after it, in page
        // order, whose rows are as wide as the header row.
        var source = tables[t];
        var first = r + 1;
        var own = false;
        for (var o = r + 1; o < rows.length; o++) if (width(rows[o]) === cols) { own = true; break; }
        if (!own) {
          source = null;
          for (var n = t + 1; n < tables.length; n++) {
            if (contains(tables[t], tables[n]) || contains(tables[n], tables[t])) continue;
            var nr = tables[n].rows;
            if (nr.length && width(nr[0]) === cols) { source = tables[n]; first = 0; break; }
          }
        }
        var data = [];
        var total = 0;
        if (source) {
          var srows = source.rows;
          for (var d = first; d < srows.length; d++) {
            if (width(srows[d]) !== cols && !srows[d].querySelector('a')) continue;
            total++;
            if (data.length < MAX_ROWS) data.push(readRow(srows[d], at));
          }
        }
        var named = [];
        for (var h = 0; h < at.length; h++) named.push(headers[at[h]]);
        return { headers: named, rows: data, more: total > MAX_ROWS };
      }
    }
    return null;
  };
  // The list's ">>" (next page) button can be pressed: more of the list is on another
  // page. Only noted, never pressed.
  var nextPage = function () {
    var els = doc.querySelectorAll('input[type="submit"]');
    for (var i = 0; i < els.length; i++) {
      if (norm(els[i].value) !== '>>') continue;
      if (els[i].disabled || els[i].getAttribute('disabled') !== null) continue;
      return true;
    }
    return false;
  };
  // The lines the app needs from the page's text: "Statement of Account as of …" and
  // "Total Records: N". Only short pieces around them leave the page.
  var body = doc.body ? norm(doc.body.textContent) : '';
  var pieces = [];
  var marks = [/Statement\s+of\s+Account\s+as\s+of/i, /Total\s+Records/i, /\bPage\s+(?:\d+\s+)?of\s+\d/i];
  for (var m = 0; m < marks.length; m++) {
    var hit = marks[m].exec(body);
    if (hit) pieces.push(body.slice(hit.index, hit.index + 60));
  }
  var tables = {};
  var names = Object.keys(specs || {});
  for (var n = 0; n < names.length; n++) tables[names[n]] = findTable(specs[names[n]]);
  return {
    url: String(doc.location && doc.location.href || '').slice(0, 300),
    title: norm(doc.title).slice(0, 100),
    text: pieces.join('\n'),
    tables: tables,
    next: nextPage(),
  };
}
/* eslint-enable no-var */

/**
 * The script the native screen evaluates in the page: the reader, called with what to
 * look for, its answer as JSON. Any error inside the page comes back as `{ error }`.
 */
function readerScript(specs) {
  return `(function () { try { return JSON.stringify((${readPartnerKonnectPage.toString()})(document, ${JSON.stringify(specs)})); }`
    + ' catch (e) { return JSON.stringify({ error: String(e && e.name || "error") }); } })()';
}

module.exports = { readPartnerKonnectPage, readerScript };
