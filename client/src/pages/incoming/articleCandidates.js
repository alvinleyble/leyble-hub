// The answers offered with the question "which of our products is this article?"
//
// Up to three of the store's products, the best first, each one tap to accept — never
// accepted without that tap, since a wrong pair puts stock on the wrong product:
//
//   1. the suggested pair for that article (migration 069), from the owner's list and
//      not yet confirmed;
//   2. products whose name fits the description printed beside the article.
//
// The description packs size, container and case size into one word ahead of the name:
// "750MLGLBTR1X12 Cola" is 750 ml, glass, 12 to a case, Cola. Other papers space them out:
// "COLA 1.5L PET X12". nameFit reads both shapes and checks a product on four things a
// person can check at a glance. A product is offered only when it clearly fits:
//
//   size       must be the same (within 3%, so 8 oz is 237 ml) — a product of another
//              size, or with no size in its name, never fits.
//   name       every name word printed on the paper is in the product's name ("ORANG"
//              and "ORANGE" are one word). "COLA ZERO" never offers plain "Cola"; a
//              brand the store does not carry offers nothing.
//   container  glass / plastic / can, when both say: different never fits; the same
//              puts it ahead.
//   case size  the paper's "x12" against the product's units per case: the same puts it
//              ahead.
//
// Of the products that fit, only those with the fewest words beyond the paper's are
// offered ("Cola 1L" for "COLA 1L", not "Cola Zero 1L" beside it); then the same
// container and case size first.
//
// Pure: no network, no storage. Used by ArticleMatchModal.jsx.

const OZ_ML = 29.5735;
export const MAX_CANDIDATES = 3;

// Words that describe the pack rather than name the drink.
const CONTAINER_WORDS = new Map([
  ['GLASS', 'glass'], ['GL', 'glass'], ['RGB', 'glass'], ['BTL', 'glass'], ['GLBTR', 'glass'], ['GLBTL', 'glass'],
  ['PET', 'plastic'], ['PLASTIC', 'plastic'],
  ['CAN', 'can'], ['CANS', 'can'],
]);
const NOISE = new Set([
  'X', 'ML', 'L', 'LT', 'LTR', 'LITER', 'LITRE', 'OZ', 'PCS', 'PC', 'CS', 'CASE', 'CASES',
  'BTR', 'BTLS', 'NR', 'RB', 'PK', 'PACK', 'THE', 'AND', 'WITH', 'OF',
]);
const CONTAINER_LABEL = { glass: 'glass', plastic: 'plastic', can: 'can' };

const SIZE_RE = /(\d+(?:\.\d+)?)(ML|LTR|LT|L|OZ)/;

function sizeOf(number, unit) {
  const n = Number(number);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (unit === 'OZ') return { ml: n * OZ_ML, text: `${n} oz` };
  if (unit === 'ML') return { ml: n, text: `${n} ml` };
  return { ml: n * 1000, text: `${n} L` };
}

function containerIn(code) {
  if (CONTAINER_WORDS.has(code)) return CONTAINER_WORDS.get(code);
  if (/PET/.test(code)) return 'plastic';
  if (/CAN/.test(code)) return 'can';
  if (/^(GL|RGB)/.test(code)) return 'glass';
  return null;
}

/**
 * Read a printed description or a product name into size, container, case size and the
 * words that name it.
 * @returns {{ size: {ml:number,text:string}|null, container: string|null, pack: number|null, words: string[] }}
 */
export function readName(text) {
  const out = { size: null, container: null, pack: null, words: [] };
  const upper = String(text || '').toUpperCase();
  for (const raw of upper.split(/[^A-Z0-9.]+/)) {
    let token = raw.replace(/^\.+|\.+$/g, '');
    if (!token) continue;
    const s = /\d/.test(token) ? token.match(SIZE_RE) : null;
    const packed = s || /(?:\d+)?X\d+(?![\d.])/.test(token);
    if (packed) {
      // A packed word: size first, then case size, and what is left is the container.
      if (s && !out.size) {
        out.size = sizeOf(s[1], s[2] === 'LTR' || s[2] === 'LT' ? 'L' : s[2]);
        token = token.replace(s[0], ' ');
      }
      const p = token.match(/(?:\d+)?X(\d+)(?![\d.])/);
      if (p) {
        out.pack = out.pack ?? Number(p[1]);
        token = token.replace(p[0], ' ');
      }
      for (const rest of token.split(/[^A-Z]+/)) {
        if (rest.length < 2) continue;
        const c = containerIn(rest);
        if (c) out.container = out.container || c;
      }
      continue;
    }
    const c = CONTAINER_WORDS.get(token);
    if (c) { out.container = out.container || c; continue; }
    if (/^X\d+$/.test(token)) continue;
    if (token.length < 2 || NOISE.has(token)) continue;
    if (!out.words.includes(token)) out.words.push(token);
  }
  return out;
}

const sameSize = (a, b) => Math.abs(a.ml - b.ml) <= 0.03 * Math.max(a.ml, b.ml);
// "ORANG" and "ORANGE" are one word; so are "SPRITE" and "SPRITES".
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * How one product's name fits a printed description, or null when it does not clearly
 * fit. `score` orders the ones that fit: the same container and the same case size each
 * add 1. `extra` counts the product's name words the paper does not print.
 * @returns {{ score:number, extra:number, why:string }|null}
 */
export function nameFit(description, product) {
  const d = typeof description === 'object' && description ? description : readName(description);
  const p = readName(product?.name);
  if (!d.size || !p.size || !sameSize(d.size, p.size)) return null;
  if (d.container && p.container && d.container !== p.container) return null;
  if (!d.words.length || !d.words.every((w) => p.words.some((x) => sameWord(w, x)))) return null;
  const words = d.words;
  let score = 0;
  const why = [d.size.text];
  if (d.container && d.container === p.container) { score += 1; why.push(CONTAINER_LABEL[d.container]); }
  const perCase = Number(product?.units_per_case);
  if (d.pack && perCase > 1 && d.pack === perCase) { score += 1; why.push(`${d.pack} to a case`); }
  why.push(words.map((w) => w[0] + w.slice(1).toLowerCase()).join(' '));
  const extra = p.words.filter((x) => !d.words.some((w) => sameWord(w, x))).length;
  return { score, extra, why: why.join(' · ') };
}

/**
 * The products whose name clearly fits a description, best first: of those that fit,
 * only the ones with the fewest words beyond the paper's, then the same container and
 * case size first, then by name.
 */
export function nameCandidates(description, products, { limit = MAX_CANDIDATES } = {}) {
  const d = readName(description);
  if (!d.size || !d.words.length) return [];
  const fits = [];
  for (const product of products || []) {
    const fit = nameFit(d, product);
    if (fit) fits.push({ product, ...fit });
  }
  if (!fits.length) return [];
  const fewest = Math.min(...fits.map((f) => f.extra));
  return fits
    .filter((f) => f.extra === fewest)
    .sort((a, b) => b.score - a.score || String(a.product.name).localeCompare(String(b.product.name)))
    .slice(0, limit);
}

/**
 * The answers offered for one question, best first, at most three.
 * @param {{ article_no?:string, description?:string }} question
 * @param {{ suggestion?: object|null, products: object[] }} opts
 * @returns {Array<{ product:object, source:'suggested'|'name', note?:string|null, why?:string }>}
 */
export function candidatesFor(question, { suggestion = null, products = [] } = {}) {
  const byId = new Map((products || []).map((p) => [String(p.id), p]));
  const out = [];
  const suggested = suggestion ? byId.get(String(suggestion.product_id)) : null;
  if (suggested) out.push({ product: suggested, source: 'suggested', note: suggestion.note || null });
  const fits = nameCandidates(question?.description || suggestion?.description, products);
  for (const f of fits) {
    if (out.length >= MAX_CANDIDATES) break;
    if (out.some((c) => String(c.product.id) === String(f.product.id))) {
      if (out[0].source === 'suggested' && String(out[0].product.id) === String(f.product.id)) out[0].why = f.why;
      continue;
    }
    out.push({ product: f.product, source: 'name', why: f.why });
  }
  return out;
}
