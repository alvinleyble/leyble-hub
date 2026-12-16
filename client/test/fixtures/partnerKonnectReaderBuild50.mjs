// The page reader as build 50 shipped it (PR #209), kept only so a test can show what
// went wrong on the real PartnerKonnect pages: it took the rows from the table holding
// the header row, and PartnerKonnect draws its header row in a table of its own, with the
// rows in a separate table after it, so it found the statement and read no lines. Never
// used by the app.
/* eslint-disable no-var */
export function readPartnerKonnectPageBuild50(doc, specs) {
  var MAX_ROWS = 600;
  var MAX_CELL = 200;
  var norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
  var key = function (s) { return norm(s).toLowerCase().replace(/[^a-z0-9]/g, ''); };
  var visible = function (el) {
    var t = typeof el.innerText === 'string' ? el.innerText : el.textContent;
    return norm(t).slice(0, MAX_CELL);
  };
  var boxValue = function (cell) {
    var boxes = cell.querySelectorAll('input, textarea');
    for (var i = 0; i < boxes.length; i++) {
      var type = String(boxes[i].type || '').toLowerCase();
      if (type === 'checkbox' || type === 'radio' || type === 'hidden' || type === 'submit'
          || type === 'button' || type === 'image' || type === 'password') continue;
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
        var data = [];
        for (var d = r + 1; d < rows.length && data.length < MAX_ROWS; d++) {
          var row = rows[d];
          // Only the wanted columns leave the page, in the order asked for. Anything
          // else in the row (the Payment Amount box) is never read.
          var picked = [];
          for (var c = 0; c < at.length; c++) picked.push(cellAt(row, at[c]));
          var links = row.querySelectorAll('a');
          var linkTexts = [];
          for (var l = 0; l < links.length && l < 50; l++) linkTexts.push(norm(links[l].textContent).slice(0, 20));
          data.push({
            cells: picked,
            checkbox: row.querySelector('input[type="checkbox"], input[type="CHECKBOX"]') !== null,
            links: linkTexts,
          });
        }
        var named = [];
        for (var h = 0; h < at.length; h++) named.push(headers[at[h]]);
        return { headers: named, rows: data, more: rows.length - (r + 1) > MAX_ROWS };
      }
    }
    return null;
  };
  // The lines the app needs from the page's text: "Statement of Account as of …" and
  // "Total Records: N". Only short pieces around them leave the page.
  var body = doc.body ? norm(doc.body.textContent) : '';
  var pieces = [];
  var marks = [/Statement\s+of\s+Account\s+as\s+of/i, /Total\s+Records/i];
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
  };
}
/* eslint-enable no-var */
