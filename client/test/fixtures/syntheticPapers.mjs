// Synthetic truckload papers for the photo-fill tests: an SIV and a load manifest laid
// out like the real ones, with every value INVENTED. Nothing here comes from a real
// paper — no real Delivery No, Load No, Shipment Number, article number, quantity or
// amount. Real papers stay off the repository (see the PR's private-proof note).
//
// One description of a paper gives two things:
//   paperSvg(paper)   an image of it, ≥ 2,000 px on the long side — rendered to JPEG by
//                     e2e/appium/fixtures/make-photofill-papers.mjs for the device test,
//                     where the real on-device reader reads it
//   paperRead(paper)  what a perfect reader would return for it, in the reader's own
//                     shape ({ w, h, lines: [{ text, box, angle, elements }] }) — what
//                     the placement unit tests read
//
// Awkward papers are made from ordinary ones: `spoil` (a pen mark across a value),
// `turn` (photographed sideways), `pages` (one SIV over two pages), a printed Total that
// does not add up, an SIV of another truck (Load No differs).

export const W = 1800;
export const H = 2600;
const SIZE = 34;
const ADV = 0.602; // DejaVu Sans Mono's advance, per em
const ROW = 50;

const cents = (s) => {
  const neg = String(s).startsWith('-');
  const [a, b = '00'] = String(s).replace('-', '').split('.');
  return (neg ? -1 : 1) * (Number(a) * 100 + Number(b.padEnd(2, '0')));
};
export const peso = (c) => {
  const neg = c < 0;
  const v = Math.abs(c);
  const whole = String(Math.floor(v / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${whole}.${String(v % 100).padStart(2, '0')}`;
};

function txt(list, text, x, y, { size = SIZE, anchor = 'start', bold = false, id } = {}) {
  list.push({ text: String(text), x, y, size, anchor, bold, id });
}

/** The SIV's worked figures, in centavos, from its items and empties. */
export function sivFigures(spec) {
  const items = spec.items.map((it) => {
    const price = cents(it.price);
    const disc = cents(it.disc || '0');
    return { ...it, amount: it.cases * price, disc_amount: it.cases * disc };
  });
  const products = items.reduce((n, i) => n + i.amount, 0);
  const discount = items.reduce((n, i) => n + i.disc_amount, 0);
  const empties = (spec.empties || []).map((e) => ({ ...e, amount: e.net * cents(e.deposit) }));
  const containers = empties.reduce((n, e) => n + e.amount, 0);
  const net = products - discount;
  const deduction = Math.floor((2 * net + 112) / 224);
  const total = spec.rule === 'one_percent' ? net + containers - deduction : net + containers;
  return {
    items, empties, products, discount, containers, total,
    sub_total_cases: items.reduce((n, i) => n + i.cases, 0),
    empties_count: empties.reduce((n, e) => n + e.net, 0),
  };
}

/**
 * The pages of one SIV.
 * @param {object} spec  { delivery_no, order_no, load_no, date:'MM/DD/YYYY', terms,
 *   items:[{ article, desc, cases, price, disc }], empties:[{ code, desc, del, ret, net, deposit }],
 *   rule:'plain'|'one_percent', pages:1|2, printed:{ total?, products?, ... } (overrides; a
 *   printed figure set to null is printed blank),
 *   emptiesBlock: true  (print the EMPTIES block even with no row, as the paper does),
 *   summaryRow: px between the TRANSACTION SUMMARY lines (default ROW) }
 * @returns {Array<paper>}  one paper per page
 */
export function sivPages(spec) {
  const f = sivFigures(spec);
  const printed = {
    products: f.products, discount: f.discount, containers: f.containers, total: f.total,
    sub_total_cases: f.sub_total_cases, empties_count: f.empties_count,
    empties_amount: f.containers, ...(spec.printed || {}),
  };
  const nPages = spec.pages || 1;
  const split = nPages === 2 ? Math.ceil(f.items.length / 2) : f.items.length;
  const chunks = nPages === 2 ? [f.items.slice(0, split), f.items.slice(split)] : [f.items];
  return chunks.map((items, pi) => {
    const t = [];
    const last = pi === chunks.length - 1;
    txt(t, 'SAMPLE BOTTLERS INC.', 90, 110, { size: 46, bold: true });
    txt(t, 'DELIVERY RECEIPT', W - 90, 110, { size: 46, bold: true, anchor: 'end' });
    txt(t, `Delivery No: ${spec.delivery_no}`, 90, 220, { id: 'delivery_no' });
    txt(t, `Ord.No: ${spec.order_no}`, 90, 270);
    txt(t, `Load No : ${spec.load_no}`, 90, 320, { id: 'load_no' });
    txt(t, `Date:${spec.date}`, 1100, 220);
    txt(t, `Payment terms: ${spec.terms} day from billing day`, 1100, 270, { size: 28 });
    txt(t, `Page:${pi + 1} of ${chunks.length}`, 1100, 320);
    txt(t, 'Sold to: SAMPLE STORE', 90, 400);

    let y = 500;
    txt(t, 'Article', 90, y, { bold: true });
    txt(t, 'DESCRIPTION', 330, y, { bold: true });
    txt(t, 'QUANTITY', 1060, y, { bold: true, anchor: 'end' });
    txt(t, 'UNIT PRICE', 1340, y, { bold: true, anchor: 'end' });
    txt(t, 'AMOUNT', W - 100, y, { bold: true, anchor: 'end' });
    y += ROW + 20;
    for (const it of items) {
      txt(t, it.article, 90, y, { id: `article:${it.article}` });
      txt(t, it.desc, 330, y);
      txt(t, it.cases, 1040, y, { anchor: 'end', id: `cases:${it.article}` });
      txt(t, peso(cents(it.price)), 1340, y, { anchor: 'end', id: `price:${it.article}` });
      txt(t, peso(it.amount), W - 100, y, { anchor: 'end', id: `amount:${it.article}` });
      y += ROW;
      if (cents(it.disc || '0')) {
        txt(t, 'Cash Discount', 330, y);
        txt(t, peso(-cents(it.disc)), 1340, y, { anchor: 'end', id: `disc:${it.article}` });
        txt(t, peso(-it.disc_amount), W - 100, y, { anchor: 'end' });
        y += ROW;
      }
      y += 14;
    }
    if (!last) {
      txt(t, 'Continued on the next page', 330, y + 40);
      return { kind: 'siv', w: W, h: H, texts: t };
    }
    y += 20;
    txt(t, 'Sub Total', 330, y, { bold: true });
    txt(t, `>>${printed.sub_total_cases}<<`, 1060, y, { anchor: 'end', id: 'sub_total_cases' });
    txt(t, peso(printed.products), W - 100, y, { anchor: 'end' });
    y += ROW * 2;

    if (f.empties.length || spec.emptiesBlock) {
      txt(t, 'EMPTIES', 400, y, { bold: true });
      txt(t, 'DEL', 900, y, { anchor: 'end', bold: true });
      txt(t, 'RET', 1020, y, { anchor: 'end', bold: true });
      txt(t, 'NET', 1140, y, { anchor: 'end', bold: true });
      txt(t, 'DEPOSIT', 1400, y, { anchor: 'end', bold: true });
      txt(t, 'AMOUNT', W - 100, y, { anchor: 'end', bold: true });
      y += ROW + 10;
      for (const e of f.empties) {
        txt(t, e.code, 90, y);
        txt(t, e.desc, 400, y, { size: 30 });
        txt(t, e.del, 900, y, { anchor: 'end' });
        txt(t, e.ret, 1020, y, { anchor: 'end' });
        txt(t, e.net, 1140, y, { anchor: 'end' });
        txt(t, peso(cents(e.deposit)), 1400, y, { anchor: 'end' });
        txt(t, peso(e.amount), W - 100, y, { anchor: 'end' });
        y += ROW;
      }
      y += 10;
      txt(t, 'TOTAL EMPTIES', 90, y, { bold: true });
      if (printed.empties_count !== null) txt(t, `>>${printed.empties_count}<<`, 1140, y, { anchor: 'end' });
      if (printed.empties_amount !== null) txt(t, `>${peso(printed.empties_amount)}<`, W - 100, y, { anchor: 'end' });
      y += ROW * 2;
    }

    txt(t, 'TRANSACTION SUMMARY', 90, y, { bold: true });
    y += ROW + 10;
    const sRow = spec.summaryRow || ROW;
    txt(t, 'Products', 1050, y);
    txt(t, peso(printed.products), W - 100, y, { anchor: 'end', id: 'products' });
    y += sRow;
    txt(t, 'Discount', 1050, y);
    txt(t, peso(-printed.discount), W - 100, y, { anchor: 'end' });
    y += sRow;
    txt(t, 'Containers', 1050, y);
    if (printed.containers !== null) txt(t, peso(printed.containers), W - 100, y, { anchor: 'end', id: 'containers' });
    y += sRow;
    txt(t, 'Total', 1050, y, { bold: true });
    txt(t, peso(printed.total), W - 100, y, { anchor: 'end', bold: true, id: 'total' });
    y += ROW * 2;
    txt(t, 'Received the above in good order:', 90, y, { size: 28 });
    return { kind: 'siv', w: W, h: H, texts: t };
  });
}

/**
 * A one-page load manifest.
 * @param {object} spec  { shipment_no, date:'DD.MM.YYYY', groups:[[{ article, desc, cases }]],
 *   empties:[{ code, desc, cases }], printed:{ total? } }
 */
export function manifestPage(spec) {
  const t = [];
  txt(t, 'LOAD MANIFEST', 90, 110, { size: 46, bold: true });
  txt(t, `Shipment Number: ${spec.shipment_no}`, 90, 220, { id: 'shipment_no' });
  txt(t, `Delivery Date ${spec.date}`, 90, 270);
  txt(t, 'Delivery Plant: SAMPLE PLANT', 1000, 220, { size: 30 });
  txt(t, 'Vehicle: TRUCK 12', 1000, 270, { size: 30 });
  txt(t, 'Forwarding Agent: SAMPLE HAULING', 1000, 320, { size: 30 });
  txt(t, 'Page 1 of 1', 90, 320);
  let y = 440;
  txt(t, 'Product', 90, y, { bold: true });
  txt(t, 'Description', 330, y, { bold: true });
  txt(t, 'Quantity', 1400, y, { bold: true, anchor: 'end' });
  y += ROW + 20;
  let total = 0;
  for (const group of spec.groups) {
    let sub = 0;
    for (const r of group) {
      txt(t, r.article, 90, y);
      txt(t, r.desc, 330, y);
      txt(t, r.cases, 1400, y, { anchor: 'end', id: `cases:${r.article}` });
      sub += r.cases;
      y += ROW;
    }
    txt(t, 'Sub-Total', 330, y, { bold: true });
    txt(t, sub, 1400, y, { anchor: 'end', bold: true });
    total += sub;
    y += ROW + 20;
  }
  y += 20;
  txt(t, 'Total For Delivered Products', 90, y, { bold: true });
  txt(t, spec.printed?.total ?? total, 1400, y, { anchor: 'end', bold: true, id: 'total' });
  y += ROW * 2;
  if (spec.empties?.length) {
    txt(t, 'EMPTIES', 90, y, { bold: true });
    y += ROW + 10;
    let et = 0;
    for (const e of spec.empties) {
      txt(t, e.code, 90, y);
      txt(t, e.desc, 330, y);
      txt(t, e.cases, 1400, y, { anchor: 'end' });
      et += e.cases;
      y += ROW;
    }
    txt(t, 'Total For Empties', 90, y + 10, { bold: true });
    txt(t, et, 1400, y + 10, { anchor: 'end', bold: true });
  }
  return { kind: 'manifest', w: W, h: H, texts: t };
}

/** A page that is neither paper: an invented note. */
export function notAPaper() {
  const t = [];
  txt(t, 'SHOPPING LIST', 120, 200, { size: 60, bold: true });
  ['Rice two sacks', 'Cooking oil', 'Eggs one tray', 'Bread', 'Soap and shampoo'].forEach((s, i) => txt(t, s, 160, 340 + i * 90, { size: 48 }));
  return { kind: 'other', w: W, h: H, texts: t };
}

// ── Read and image ──────────────────────────────────────────────────────────

const width = (text, size) => text.length * size * ADV;

function placed(item) {
  const wdt = width(item.text, item.size);
  const left = item.anchor === 'end' ? item.x - wdt : item.x;
  return { left, top: item.y - item.size * 0.78, right: left + wdt, bottom: item.y + item.size * 0.22 };
}

function turnBox([l, t, r, b], turn, w, h) {
  // The page turned clockwise by `turn` degrees: where a box lands in the turned image.
  const pts = [[l, t], [r, b]].map(([x, y]) => {
    if (turn === 90) return [h - y, x];
    if (turn === 180) return [w - x, h - y];
    if (turn === 270) return [y, w - x];
    return [x, y];
  });
  return [Math.min(pts[0][0], pts[1][0]), Math.min(pts[0][1], pts[1][1]), Math.max(pts[0][0], pts[1][0]), Math.max(pts[0][1], pts[1][1])]
    .map((v) => Math.round(v));
}

/**
 * What a perfect reader returns for the paper.
 * @param {object} [opts]
 * @param {number} [opts.turn]   0 / 90 / 180 / 270 — the page photographed turned
 * @param {object} [opts.spoil]  { [id]: 'text as read' | null } — a value under a pen
 *                               mark: read as something else, or (null) not at all
 */
export function paperRead(paper, { turn = 0, spoil = {} } = {}) {
  const lines = [];
  for (const item of paper.texts) {
    let text = item.text;
    if (item.id && Object.prototype.hasOwnProperty.call(spoil, item.id)) {
      if (spoil[item.id] === null) continue;
      text = spoil[item.id];
    }
    const box = placed({ ...item, text });
    const elements = [];
    let offset = 0;
    for (const word of text.split(' ')) {
      if (word) {
        const l = box.left + offset * item.size * ADV;
        elements.push({ text: word, box: turnBox([l, box.top, l + width(word, item.size), box.bottom], turn, paper.w, paper.h) });
      }
      offset += word.length + 1;
    }
    lines.push({
      text,
      box: turnBox([box.left, box.top, box.right, box.bottom], turn, paper.w, paper.h),
      angle: turn === 270 ? -90 : turn,
      elements,
    });
  }
  const sideways = turn === 90 || turn === 270;
  return { w: sideways ? paper.h : paper.w, h: sideways ? paper.w : paper.h, turn: 0, ms: 1, lines };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The paper as an SVG image (render it to JPEG with sharp).
 * @param {object} [opts]
 * @param {number} [opts.turn]       photographed turned clockwise by this many degrees
 * @param {string[]} [opts.penOver]  ids of values to scribble over with a pen
 * @param {number} [opts.scale]      1 = 1800 × 2600 px
 */
export function paperSvg(paper, { turn = 0, penOver = [], scale = 1 } = {}) {
  const body = paper.texts.map((it) => `<text x="${it.x}" y="${it.y}" font-size="${it.size}" text-anchor="${it.anchor}"${it.bold ? ' font-weight="bold"' : ''}>${esc(it.text)}</text>`).join('\n');
  const pens = paper.texts.filter((it) => it.id && penOver.includes(it.id)).map((it) => {
    const b = placed(it);
    const midY = (b.top + b.bottom) / 2;
    const steps = 8;
    const dx = (b.right - b.left) / steps;
    let d = `M ${b.left - 6} ${midY}`;
    for (let i = 1; i <= steps; i += 1) d += ` L ${b.left + i * dx} ${i % 2 ? b.top - 4 : b.bottom + 4}`;
    return `<path d="${d}" stroke="#1d3fbf" stroke-width="7" fill="none" stroke-linecap="round"/>`;
  }).join('\n');
  const sideways = turn === 90 || turn === 270;
  const w = (sideways ? paper.h : paper.w) * scale;
  const h = (sideways ? paper.w : paper.h) * scale;
  const transform = turn === 90 ? `translate(${paper.h} 0) rotate(90)`
    : turn === 180 ? `translate(${paper.w} ${paper.h}) rotate(180)`
      : turn === 270 ? `translate(0 ${paper.w}) rotate(270)` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${sideways ? paper.h : paper.w} ${sideways ? paper.w : paper.h}">
<rect width="100%" height="100%" fill="#f7f5ef"/>
<g transform="${transform}" font-family="DejaVu Sans Mono, monospace" fill="#1a1a1a">
${body}
${pens}
</g>
</svg>`;
}

// ── The truckload the tests and the device run use ─────────────────────────
//
// Truck "5550001": a load manifest, a two-page SIV, a one-page SIV, and an SIV of
// another truck. Every number is invented.

export const TRUCK = {
  manifest: {
    shipment_no: '5550001', date: '03.12.2026',
    groups: [
      [{ article: '900101', desc: 'SAMPLE COLA 8OZ RGB X24', cases: 30 }, { article: '900102', desc: 'SAMPLE ORANGE 8OZ RGB X24', cases: 12 }],
      [{ article: '900103', desc: 'SAMPLE LEMON 1.5L PET X12', cases: 10 }, { article: '900104', desc: 'SAMPLE WATER 500ML X24', cases: 8 }],
    ],
    empties: [{ code: '501', desc: 'EMPTY SHELL 8OZ', cases: 42 }],
  },
  sivA: {
    delivery_no: '800000101', order_no: '4400101', load_no: '5550001', date: '12/03/2026', terms: 7, pages: 2,
    rule: 'one_percent',
    items: [
      { article: '900101', desc: 'SAMPLE COLA 8OZ RGB X24', cases: 30, price: '250.00', disc: '5.00' },
      { article: '900102', desc: 'SAMPLE ORANGE 8OZ RGB X24', cases: 12, price: '250.00', disc: '5.00' },
      { article: '900103', desc: 'SAMPLE LEMON 1.5L PET X12', cases: 6, price: '480.00' },
    ],
    empties: [{ code: '501', desc: 'EMPTY SHELL 8OZ', del: 42, ret: 40, net: 2, deposit: '60.00' }],
  },
  sivB: {
    delivery_no: '800000102', order_no: '4400102', load_no: '5550001', date: '12/03/2026', terms: 7, pages: 1,
    rule: 'plain',
    items: [
      { article: '900103', desc: 'SAMPLE LEMON 1.5L PET X12', cases: 4, price: '480.00' },
      { article: '900104', desc: 'SAMPLE WATER 500ML X24', cases: 8, price: '200.00', disc: '2.50' },
    ],
    empties: [],
  },
  // On another truck: its Load No differs.
  sivOther: {
    delivery_no: '800000199', order_no: '4400199', load_no: '5550009', date: '12/03/2026', terms: 7, pages: 1,
    rule: 'plain',
    items: [{ article: '900104', desc: 'SAMPLE WATER 500ML X24', cases: 5, price: '200.00' }],
    empties: [],
  },
};

/**
 * The same truck with its numbers made from `n` (0–99999), so a device run can enter it
 * again without its Delivery No being taken already. Still invented. `printed`
 * ('MM/DD/YYYY') prints every paper on another day than TRUCK's 12/03/2026.
 */
export function makeTruck(n, { printed } = {}) {
  const k = String(n).padStart(5, '0');
  const shipment = `55${k}`;
  const other = `56${k}`;
  const siv = printed ? { date: printed } : {};
  const manifest = printed ? { date: `${printed.slice(3, 5)}.${printed.slice(0, 2)}.${printed.slice(6)}` } : {};
  return {
    manifest: { ...TRUCK.manifest, ...manifest, shipment_no: shipment },
    sivA: { ...TRUCK.sivA, ...siv, delivery_no: `80${k}01`, order_no: `44${k}`, load_no: shipment },
    sivB: { ...TRUCK.sivB, ...siv, delivery_no: `80${k}02`, order_no: `45${k}`, load_no: shipment },
    sivOther: { ...TRUCK.sivOther, ...siv, delivery_no: `80${k}99`, order_no: `46${k}`, load_no: other },
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
/** 'YYYY-MM-DD' → the 'MM/DD/YYYY' an SIV prints. */
export const printedDate = (day) => `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`;

/**
 * The days the device-run papers are printed, 'YYYY-MM-DD', worked out from the run's
 * own Manila day. Each truck comes the day before its papers (a first guess). They sit
 * in a window that never ages out either way:
 *   - never before 12/10/2026: stock only moves for a truck from 12am Dec 7, 2026 Manila
 *     on (ADR 0028, server/src/lib/stockStart.js);
 *   - a few days back from the run: an SIV is archived 60 days after its truck (ADR
 *     0022) and then leaves the Incoming sheet, which a fixed date would reach.
 *   main     the photofill truck's papers (and manifest-check's)
 *   dumpA    the dump's first truck (two SIVs)    dumpB  its second truck (one SIV)
 *   picked   the truck day picked for the dump's undated truck
 */
export function devicePaperDays(now = new Date()) {
  const today = Date.parse(isoDay(now.getTime() + 8 * 60 * 60 * 1000));
  const base = Math.max(today - 6 * DAY_MS, Date.parse('2026-12-10'));
  return { main: isoDay(base + 2 * DAY_MS), dumpA: isoDay(base), dumpB: isoDay(base + 2 * DAY_MS), picked: isoDay(base + 3 * DAY_MS) };
}

/** The day before 'YYYY-MM-DD': the truck day a printed date makes, as a first guess. */
export const dayBefore = (day) => isoDay(Date.parse(day) - DAY_MS);
