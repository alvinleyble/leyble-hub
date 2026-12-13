// A money figure printed on an SIV that was cut off at the form's right edge — pure
// functions, no React.
//
// Every money figure on an SIV is printed with two decimals after a dot, and commas
// group the thousands in threes: 6,400.00, 155,200.00. A printed figure that does not
// end in ".dd", or whose last comma group is not three digits, was cut off where the
// paper ran out: `6,40`, `112,00`, `155,20`, `112,000`. Such a figure is NEVER a number —
// `6,40` is not ₱6.40. It is used only as a check: it agrees with a worked-out figure
// when it is the start of that figure as the paper prints it (`6,40` agrees with
// 6,400.00, not with 640.00, because the comma after the 6 says there are thousands).
//
// The reader (photo/readText.js parseCutOff) hands a cut-off figure on as its printed
// text with CUT_MARK at the end ("-6,40…"), in the same places a read amount would go.
// Only the mark makes it one: a person who types "112,000" means ₱112,000.00, and
// toCentavos reads it so. A value carrying the mark is refused by toCentavos, so it can
// never be added up by mistake. The server's second reader refuses such figures too
// (server/src/lib/secondReader/index.js money()), so neither side ever reads one as a
// number.

export const CUT_MARK = '…';

const CUT_RE = /^(-)?(\d{1,3}(?:,\d{3})*(?:,\d{0,3})?(?:\.\d?)?)$/;

/**
 * A cut-off figure as the reader hands it on → { neg, text } (text without sign or
 * mark: "6,40"), or null for anything else — a number, a blank, a typed value.
 */
export function cutOffOf(value) {
  if (typeof value !== 'string' || !value.endsWith(CUT_MARK)) return null;
  const t = value.slice(0, -CUT_MARK.length).replace(/−/g, '-').replace(/[₱\s]/g, '');
  const m = CUT_RE.exec(t);
  if (!m || !/\d/.test(m[2])) return null;
  return { neg: Boolean(m[1]), text: m[2] };
}

export const isCutOff = (value) => cutOffOf(value) !== null;

/** Whole centavos as the paper prints them, without a sign: 640000 → "6,400.00". */
export function printedText(cents) {
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * Does a cut-off figure agree with a worked-out one (centavos)? It does when it is the
 * start of the worked-out figure as printed. Sizes are compared: a discount is printed
 * negative and worked out as a positive figure.
 */
export function cutOffAgrees(value, cents) {
  const cut = cutOffOf(value);
  if (!cut || cents === null || cents === undefined || !Number.isInteger(cents)) return false;
  const full = printedText(cents);
  return full.length > cut.text.length && full.startsWith(cut.text);
}

/** A cut-off figure in words, for "Paper: …": "155,20… (cut off)", "−6,40… (cut off)". */
export function cutOffText(value) {
  const cut = cutOffOf(value);
  if (!cut) return null;
  return `${cut.neg ? '−' : ''}${cut.text}${CUT_MARK} (cut off)`;
}

/**
 * The first of `candidates` (centavos) a cut-off figure agrees with, or null. Used for a
 * cut-off printed Total: when it agrees with the Total worked out (plainly or with the
 * 1% deduction), that is the Total the paper printed.
 */
export function agreeingFigure(value, candidates) {
  for (const c of candidates) if (cutOffAgrees(value, c)) return c;
  return null;
}
