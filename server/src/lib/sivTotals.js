// The worked-out Total of a Coca-Cola SIV, in exact centavos.
//
// Client mirror: client/src/utils/sivTotals.js. KEEP THE TWO IN STEP — the form shows
// the check as it is typed and the server stores the result, so a difference between
// the two would have the screen and the saved SIV disagree about whether the paper
// matched. server/test/siv-entry.test.js runs both over the same cases.
//
// No floats anywhere: every amount is parsed from its decimal text into a whole number
// of centavos (Number is exact for integers far beyond any SIV), and the one division
// in the rules rounds half up explicitly.
//
// The paper's TRANSACTION SUMMARY:
//   Products    Σ cases × unit price per case
//   Discount    Σ cases × cash discount per case (printed negative)
//   Containers  the EMPTIES block's deposit amount, typed as printed (default 0.00)
//   Total
//
// Two rules have produced that Total:
//   plain        Products − Discount + Containers
//   one_percent  plain − round_half_up(1% × (Products − Discount) / 1.12)
//                printed on papers since early December 2026; no line on the paper
//                names the deduction, and older papers do not have it.
// A printed Total equal to either result is a match, recorded by rule name. BO and
// Cancelled cases do not change it: the printed Total is what the paper says before
// anything goes back on the truck.

const MONEY_RE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parses a peso amount into whole centavos. Accepts a number or a decimal string
 * ("1,234.50", "-10", "250.00"). Returns null for an empty value and throws for
 * anything that is not an amount with at most two decimals.
 */
function toCentavos(value) {
  if (value === null || value === undefined) return null;
  let text = typeof value === 'number' ? String(value) : String(value);
  text = text.replace(/,/g, '').replace(/−/g, '-').replace(/₱/g, '').trim();
  if (text === '') return null;
  const m = MONEY_RE.exec(text);
  if (!m) {
    const err = new Error(`Not a peso amount: ${value}`);
    err.status = 400;
    throw err;
  }
  const cents = Number(m[2]) * 100 + Number((m[3] || '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}

/** Whole centavos back to the "1234.50" text NUMERIC columns and JSON carry. */
function centavosToText(cents) {
  if (cents === null || cents === undefined) return null;
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// round_half_up(numerator / denominator) for integers, half away from zero.
function divRoundHalfUp(numerator, denominator) {
  const sign = Math.sign(numerator) * Math.sign(denominator);
  const n = Math.abs(numerator);
  const d = Math.abs(denominator);
  return sign * Math.floor((2 * n + d) / (2 * d));
}

/**
 * 1% of (Products − Discount) / 1.12, in centavos, rounded half up to the centavo.
 * net × 0.01 / 1.12 = net / 112.
 */
function onePercentDeduction(netCentavos) {
  return divRoundHalfUp(netCentavos, 112);
}

/**
 * @param {object}  siv
 * @param {Array<{cases, unit_price, discount_per_case}>} siv.lines
 * @param {string|number} [siv.containers_amount]  default 0.00
 * @param {string|number} [siv.printed_total]      as typed; may be absent
 * @returns {{products, discount, containers, net, deduction, plain, withDeduction,
 *            printed, rule, difference}}  all in centavos (printed/difference null
 *            when no printed Total was typed). `rule` is 'plain', 'one_percent' or null.
 *            `difference` is printed − the closer of the two results.
 */
function computeSivTotals({ lines = [], containers_amount, printed_total } = {}) {
  let products = 0;
  let discount = 0;
  for (const line of lines) {
    const cases = Number(line.cases);
    if (!Number.isInteger(cases) || cases <= 0) continue;
    const price = toCentavos(line.unit_price) || 0;
    // Typed either way round ("10" or "-10" as printed); stored and summed as a magnitude.
    const disc = Math.abs(toCentavos(line.discount_per_case) || 0);
    products += cases * price;
    discount += cases * disc;
  }
  const containers = toCentavos(containers_amount) || 0;
  const net = products - discount;
  const deduction = onePercentDeduction(net);
  const plain = net + containers;
  const withDeduction = plain - deduction;
  const printed = toCentavos(printed_total);

  let rule = null;
  let difference = null;
  if (printed !== null) {
    if (printed === plain) rule = 'plain';
    else if (printed === withDeduction) rule = 'one_percent';
    const dPlain = printed - plain;
    const dWith = printed - withDeduction;
    difference = rule ? 0 : (Math.abs(dWith) <= Math.abs(dPlain) ? dWith : dPlain);
  }

  return { products, discount, containers, net, deduction, plain, withDeduction, printed, rule, difference };
}

/**
 * The comparison form of a number printed on the paper (Delivery No, Load No, an
 * article number): trimmed, upper-cased, leading zeros dropped, so "00123" and "123"
 * are the same. Mirrors the GENERATED `delivery_no_key` / `load_no_key` columns and
 * `supplier_article_matches.article_key` (migration 053) exactly. Null when blank.
 */
function paperNumberKey(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().toUpperCase();
  if (text === '') return null;
  return text.replace(/^0+/, '') || '0';
}

/**
 * An article number as it is kept: with no spaces in it. An article number is one run of
 * digits, so "107 001" typed or read with a gap is the same article as "107001".
 */
function articleText(value) {
  if (value === null || value === undefined) return value;
  return String(value).replace(/\s+/g, '');
}

/**
 * The comparison form of an article number: paperNumberKey of its text with no spaces,
 * so " 00107 001 " and "107001" are one article. What supplier_article_matches and
 * supplier_article_suggestions are keyed by (migrations 053, 069).
 */
function articleKey(value) {
  return paperNumberKey(articleText(value));
}

module.exports = { toCentavos, centavosToText, onePercentDeduction, computeSivTotals, paperNumberKey, articleText, articleKey };
