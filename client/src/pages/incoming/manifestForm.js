// Load manifest form state — pure functions, no React.
//
// ── Where a photo will fill the form ──────────────────────────────────────────
// `manifestToFormState(manifest)` is THE one place a plain load manifest object becomes
// the form, the same way `sivToFormState` is for an SIV (sivForm.js). Typing,
// correcting a saved manifest and — in a later piece — reading the paper from a photo
// all go through it; ManifestFormModal takes the object as its `prefill` prop.
//
//   {
//     shipment_no,
//     delivery_date:  'YYYY-MM-DD', or as printed 'DD.MM.YYYY',
//     printed_total_cases,          // "Total For Delivered Products"
//     lines: [{ article_no, description, cases }],
//   }
//
// Only what is used is captured: the empties and pallet rows, Sub-Totals, plant,
// vehicle, weights, page numbers and the ADJUSTMENTS / RETURNS columns are not.

let keySeq = 0;
const nextKey = () => `m${Date.now().toString(36)}${(keySeq++).toString(36)}`;
const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

// The paper prints the Delivery Date as DD.MM.YYYY; a date input wants YYYY-MM-DD.
export function manifestDateText(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const printed = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  if (printed) return `${printed[3]}-${printed[2].padStart(2, '0')}-${printed[1].padStart(2, '0')}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA');
}

export function emptyManifestLine(over = {}) {
  return { _key: nextKey(), article_no: '', description: '', cases: '', ...over };
}

/** A plain load manifest object (see the header) → form state. The single prefill point. */
export function manifestToFormState(manifest = {}) {
  const lines = (manifest.lines || []).map((l) => emptyManifestLine({
    article_no: text(l.article_no), description: text(l.description), cases: text(l.cases),
  }));
  return {
    shipment_no: text(manifest.shipment_no),
    delivery_date: manifestDateText(manifest.delivery_date),
    printed_total_cases: text(manifest.printed_total_cases),
    lines: lines.length ? lines : [emptyManifestLine()],
  };
}

const isBlank = (l) => !['article_no', 'description', 'cases'].some((k) => text(l[k]) !== '');
export const filledManifestLines = (form) => form.lines.filter((l) => !isBlank(l));

/** The rows' cases added up, and whether that equals the printed total (if typed). */
export function manifestRowsTotal(form) {
  const sum = filledManifestLines(form).reduce((n, l) => {
    const c = Number(l.cases);
    return n + (Number.isInteger(c) && c > 0 ? c : 0);
  }, 0);
  const printedText = text(form.printed_total_cases);
  const printed = printedText === '' ? null : Number(printedText);
  const valid = printed !== null && Number.isInteger(printed) && printed >= 0;
  return { sum, printed: valid ? printed : null, matches: valid ? printed === sum : null };
}

export function validateManifestForm(form) {
  const e = {};
  if (!text(form.shipment_no)) e.shipment_no = 'Shipment Number is required.';
  const total = text(form.printed_total_cases);
  if (total !== '' && !(Number.isInteger(Number(total)) && Number(total) >= 0)) {
    e.printed_total_cases = 'Whole cases, as printed.';
  }
  const lines = filledManifestLines(form);
  if (!lines.length) e.lines = 'Add at least one product row from the manifest.';
  const lineErrors = {};
  for (const l of lines) {
    const le = {};
    if (!text(l.article_no)) le.article_no = 'Article number is required.';
    const c = Number(l.cases);
    if (!text(l.cases)) le.cases = 'Cases is required.';
    else if (!Number.isInteger(c) || c <= 0) le.cases = 'Whole cases, more than 0.';
    if (Object.keys(le).length) lineErrors[l._key] = le;
  }
  if (Object.keys(lineErrors).length) e.lineErrors = lineErrors;
  return e;
}

/** Form state → POST/PATCH /incoming/manifests body. */
export function manifestFormToPayload(form) {
  const total = text(form.printed_total_cases);
  return {
    shipment_no: text(form.shipment_no),
    delivery_date: text(form.delivery_date) || null,
    printed_total_cases: total === '' ? null : Number(total),
    lines: filledManifestLines(form).map((l) => ({
      article_no: text(l.article_no),
      description: text(l.description) || null,
      cases: Number(l.cases),
    })),
  };
}
