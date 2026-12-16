// What PartnerKonnect should ask for one SIV, in exact centavos, and when it is due.
//
// Client mirror: client/src/utils/sivReturns.js. KEEP THE TWO IN STEP — the screens work
// the amount out as it is typed, the server works it out for the list by SIV, and the
// two must say the same thing. server/test/siv-returns.test.js runs both.
//
// PartnerKonnect, Coca-Cola's portal, lists one line per SIV. Whatever went back on the
// truck and is written on an SIV comes off that one SIV's Total:
//
//   start from the printed Total
//   − the empties that went back: cases × that size's deposit per case
//   − the goods of the cases that went back (BO, and Cancelled — see below) at the
//     price after cash discount; when the Total follows the `one_percent` rule that
//     goods amount is cut by round_half_up(amount / 112), taken ONCE on the SIV's whole
//     goods amount, never case by case
//   − the container deposit of each of those cases whose item comes in returnable glass,
//     at the deposit per case of that item's line in the SIV's EMPTIES block
//
// Never a guess and never an unknown read as zero. With no printed Total there is no
// amount. A case that went back whose container deposit cannot be told from the
// EMPTIES block is a `deposit` gap until somebody types it. The result can be below
// zero (a small SIV with many empties back); it is shown as it is.
//
// The due date is the day the truck came plus the printed payment terms, in calendar
// days, with no shift for weekends — the way PartnerKonnect counts it.

const { computeSivTotals, onePercentDeduction, toCentavos } = require('./sivTotals');

// ── The one assumption ─────────────────────────────────────────────────────────
// No paper or PartnerKonnect line with a Cancelled product has been seen yet. Until
// one has, a Cancelled case is taken off exactly as a BO case is: its goods at the
// price after cash discount (inside the same once-on-the-whole 1% cut) and its
// container deposit. This flag is the only place that decides it.
const CANCELLED_TAKEN_OFF_LIKE_BO = true;

const SEARCH_BUDGET = 50000;

function cents(value) {
  try {
    return toCentavos(value);
  } catch {
    return undefined; // typed but not an amount
  }
}

function wholeOrZero(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 0;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * Which EMPTIES line each item's containers are on, where the paper allows only one
 * answer. The EMPTIES block prints one line per container kind, with the cases
 * delivered (DEL) in it; the items in that container add up to its DEL. Every way of
 * putting the items into the lines (or into no line: plastic) that makes each line's
 * DEL come out exactly is tried. An item gets a deposit only when every such way gives
 * it the same one.
 *
 * @returns {Array<{known:boolean, deposit?:number, source?:string, empties?:object}>}
 *          one per line, in order
 */
function depositsFromEmpties({ lines = [], empties = [], containers_amount } = {}) {
  const unknown = () => lines.map(() => ({ known: false }));
  const rows = [];
  for (const e of empties || []) {
    const dep = cents(e?.deposit_per_case);
    if (dep === undefined) return unknown();
    if (dep === null || dep <= 0) continue; // not a container with a deposit
    const del = e.delivered === null || e.delivered === undefined || String(e.delivered).trim() === ''
      ? null : Number(e.delivered);
    rows.push({ deposit: dep, delivered: del, empties: e });
  }

  if (!rows.length) {
    const containers = cents(containers_amount);
    // Nothing on the paper carries a container deposit: Containers 0.00 and no EMPTIES
    // line with a deposit. Nothing on it can be credited one back.
    if (containers === null || containers === 0) {
      return lines.map(() => ({ known: true, deposit: 0, source: 'no_containers' }));
    }
    return unknown(); // Containers charged, but the EMPTIES block was not entered
  }
  if (rows.some((r) => !Number.isInteger(r.delivered) || r.delivered < 0)) return unknown();

  const caseCounts = lines.map((l) => {
    const n = Number(l?.cases);
    return Number.isInteger(n) && n > 0 ? n : 0;
  });
  // For each item, the set of row indexes it can sit on (-1 = no container line).
  const possible = lines.map(() => new Set());
  const remaining = rows.map((r) => r.delivered);
  const assign = new Array(lines.length).fill(-1);
  let steps = 0;
  let found = 0;
  let exhausted = false;

  // Items with no cases sit nowhere; the rest in order, largest first, so a line fills
  // or overflows early and the search stays small.
  const order = caseCounts.map((c, i) => i).filter((i) => caseCounts[i] > 0)
    .sort((a, b) => caseCounts[b] - caseCounts[a]);
  const suffix = new Array(order.length + 1).fill(0);
  for (let k = order.length - 1; k >= 0; k -= 1) suffix[k] = suffix[k + 1] + caseCounts[order[k]];

  const walk = (k) => {
    steps += 1;
    if (steps > SEARCH_BUDGET) { exhausted = true; return; }
    if (k === order.length) {
      if (remaining.every((r) => r === 0)) {
        found += 1;
        order.forEach((i) => possible[i].add(assign[i]));
      }
      return;
    }
    // Every row still short must be fillable by what is left.
    const short = remaining.reduce((n, r) => n + r, 0);
    if (short > suffix[k]) return;
    const i = order[k];
    for (let r = 0; r < rows.length && !exhausted; r += 1) {
      if (remaining[r] >= caseCounts[i]) {
        remaining[r] -= caseCounts[i];
        assign[i] = r;
        walk(k + 1);
        remaining[r] += caseCounts[i];
      }
    }
    if (exhausted) return;
    assign[i] = -1;
    walk(k + 1);
  };
  walk(0);

  if (exhausted || found === 0) return unknown();
  return lines.map((l, i) => {
    if (!caseCounts[i]) return { known: false };
    const set = possible[i];
    if (set.size !== 1) return { known: false };
    const r = [...set][0];
    if (r === -1) return { known: true, deposit: 0, source: 'not_in_empties' };
    return { known: true, deposit: rows[r].deposit, source: 'empties', empties: rows[r].empties };
  });
}

/**
 * @param {object} siv
 * @param {string|number} [siv.printed_total]
 * @param {string|number} [siv.containers_amount]
 * @param {Array<{article_no?, description?, cases, unit_price, discount_per_case,
 *                bo_cases?, cancelled_cases?, return_deposit_per_case?}>} siv.lines
 *        `return_deposit_per_case` is the deposit per case somebody typed for this
 *        item's cases that went back; it wins over the EMPTIES block.
 * @param {Array<{code?, description?, delivered?, deposit_per_case?}>} [siv.empties]
 *        the printed EMPTIES block
 * @param {Array<{size_name, cases, deposit_per_case}>} [siv.returned_empties]
 *        the empties that went back, written on this SIV
 * @returns {object} all money in centavos:
 *   printed           the printed Total, or null
 *   rule              'plain' | 'one_percent' | null (how the Total was worked out)
 *   empties           [{ size_name, cases, deposit, amount }]   empties back
 *   emptiesTotal
 *   goods             [{ index, article_no, description, bo, cancelled, cases,
 *                        pricePerCase, amount }]               full cases back
 *   goodsAmount       their goods before the 1% cut
 *   onePercentCut     the cut (0 on a `plain` Total)
 *   goodsTotal        goodsAmount − onePercentCut
 *   deposits          [{ index, article_no, description, cases, deposit, amount,
 *                        source: 'typed'|'empties'|'no_containers'|'not_in_empties' }]
 *   depositsTotal
 *   takenOff          emptiesTotal + goodsTotal + depositsTotal (of the known parts)
 *   amount            printed − takenOff, or null while anything is missing
 *   missing           [{ type: 'printed_total' } | { type: 'rule' }
 *                      | { type: 'deposit', index, article_no, description }
 *                      | { type: 'empties', index } ]
 */
function computeAmountToPay({
  printed_total, containers_amount, lines = [], empties = [], returned_empties = [],
} = {}) {
  const missing = [];
  const printed = cents(printed_total);
  if (printed === null || printed === undefined) missing.push({ type: 'printed_total' });

  const totals = (() => {
    try {
      return computeSivTotals({
        lines: lines.map((l) => ({
          cases: Number(l.cases), unit_price: l.unit_price, discount_per_case: l.discount_per_case,
        })),
        containers_amount,
        printed_total: printed === undefined ? null : printed_total,
      });
    } catch {
      return { rule: null };
    }
  })();

  // ── Empties back ────────────────────────────────────────────────────────────
  const emptiesBack = [];
  (returned_empties || []).forEach((e, index) => {
    const n = Number(e?.cases);
    const deposit = cents(e?.deposit_per_case);
    if (!Number.isInteger(n) || n <= 0 || deposit === null || deposit === undefined || deposit < 0) {
      missing.push({ type: 'empties', index });
      return;
    }
    emptiesBack.push({ size_name: e.size_name || '', cases: n, deposit, amount: n * deposit });
  });
  const emptiesTotal = emptiesBack.reduce((s, e) => s + e.amount, 0);

  // ── Full cases back: BO, and Cancelled taken off the same way ────────────────
  const inferred = depositsFromEmpties({ lines, empties, containers_amount });
  const goods = [];
  const deposits = [];
  lines.forEach((l, index) => {
    const cases = Number(l?.cases);
    if (!Number.isInteger(cases) || cases <= 0) return;
    const bo = wholeOrZero(l.bo_cases);
    const cancelled = wholeOrZero(l.cancelled_cases);
    const back = bo + (CANCELLED_TAKEN_OFF_LIKE_BO ? cancelled : 0);
    if (!back) return;
    const price = cents(l.unit_price) || 0;
    const disc = Math.abs(cents(l.discount_per_case) || 0);
    const pricePerCase = price - disc;
    const base = { index, article_no: l.article_no || '', description: l.description || '' };
    goods.push({ ...base, bo, cancelled, cases: back, pricePerCase, amount: back * pricePerCase });

    const typed = cents(l.return_deposit_per_case);
    if (typed !== null && typed !== undefined && typed >= 0) {
      deposits.push({ ...base, cases: back, deposit: typed, amount: back * typed, source: 'typed' });
    } else if (inferred[index]?.known) {
      const { deposit, source, empties: row } = inferred[index];
      deposits.push({
        ...base, cases: back, deposit, amount: back * deposit, source,
        ...(row ? { empties_line: [row.code, row.description].filter(Boolean).join(' · ') } : {}),
      });
    } else {
      missing.push({ type: 'deposit', ...base });
    }
  });
  const goodsAmount = goods.reduce((s, g) => s + g.amount, 0);
  let onePercentCut = 0;
  if (goodsAmount !== 0) {
    if (totals.rule === 'one_percent') onePercentCut = onePercentDeduction(goodsAmount);
    // Whether the 1% comes off the goods depends on which rule printed the Total. With
    // a Total that matches neither, that cannot be told.
    else if (totals.rule !== 'plain' && printed !== null && printed !== undefined) missing.push({ type: 'rule' });
  }
  const goodsTotal = goodsAmount - onePercentCut;
  const depositsTotal = deposits.reduce((s, d) => s + d.amount, 0);
  const takenOff = emptiesTotal + goodsTotal + depositsTotal;

  return {
    printed: printed === undefined ? null : printed,
    rule: totals.rule || null,
    empties: emptiesBack,
    emptiesTotal,
    goods,
    goodsAmount,
    onePercentCut,
    goodsTotal,
    deposits,
    depositsTotal,
    takenOff,
    amount: missing.length ? null : printed - takenOff,
    missing,
  };
}

/**
 * One SIV as the list by SIV shows it: the due date, the printed Total, what went back
 * and what PartnerKonnect should ask. Money in centavos. The server answers its list
 * with this and the device builds the same shape for an SIV still waiting to sync.
 */
function sivSummary(siv = {}, truckDay = null) {
  const r = computeAmountToPay(siv);
  let bo = 0;
  let cancelled = 0;
  for (const l of siv.lines || []) {
    bo += wholeOrZero(l.bo_cases);
    cancelled += wholeOrZero(l.cancelled_cases);
  }
  return {
    due_date: dueDate(truckDay, siv.payment_terms_days),
    printed: r.printed,
    taken_off: r.takenOff,
    // The parts of what was taken off, for the PartnerKonnect check's working.
    empties_total: r.emptiesTotal,
    goods_total: r.goodsTotal,
    deposits_total: r.depositsTotal,
    amount: r.amount,
    missing: [...new Set(r.missing.map((m) => m.type))],
    bo_cases: bo,
    cancelled_cases: cancelled,
    empties_back: r.empties.map((e) => ({ size_name: e.size_name, cases: e.cases })),
    empties_back_cases: r.empties.reduce((n, e) => n + e.cases, 0),
  };
}

/** True when anything went back on this SIV (full cases or empties). */
function anythingWentBack(result) {
  return Boolean(result && (result.goods.length || result.empties.length
    || result.missing.some((m) => m.type === 'empties')));
}

/**
 * The day PartnerKonnect counts the payment terms to: the day the truck came plus the
 * printed terms, in calendar days. 'YYYY-MM-DD', or null without both.
 */
function dueDate(truckDay, paymentTermsDays) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(truckDay || '')) ? String(truckDay) : null;
  const terms = Number(paymentTermsDays);
  if (!day || paymentTermsDays === null || paymentTermsDays === undefined || String(paymentTermsDays).trim() === ''
      || !Number.isInteger(terms) || terms <= 0) return null;
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d + terms));
  return at.toISOString().slice(0, 10);
}

module.exports = {
  CANCELLED_TAKEN_OFF_LIKE_BO, depositsFromEmpties, computeAmountToPay, sivSummary, anythingWentBack, dueDate,
};
