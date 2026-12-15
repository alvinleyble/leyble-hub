// Arrows, boxes and words drawn over the app while a clip is recorded (ADR 0025). They
// are ordinary page elements laid over everything, so each screenshot carries them; the
// app itself never sees them (pointer-events: none) and they are removed before a tap.
//
// Sized for a phone: a clip recorded 1280 wide is shown about 360 wide there, so words
// are drawn at least 44 px tall here (52 px type) and strokes are thick.

export const COLOR = '#ea580c'; // orange-600: stands out on white, slate and the pink Returns
const FONT = 52;
const STROKE = 8;
const PAD = 10;

/**
 * Draws on the page. `items`:
 *   { box: selector }                       a box around the element
 *   { box: selector, label, side }           …with a label beside it and an arrow to it;
 *                                            side 'above' | 'below' | 'left' | 'right'
 *   { box: selector, gap }                   how far the label sits from the box (px)
 *   { tap: selector }                        a ring where a finger is about to tap
 */
export async function annotate(page, items) {
  await page.evaluate(({ items, COLOR, FONT, STROKE, PAD }) => {
    document.getElementById('__annot')?.remove();
    const W = window.innerWidth;
    const H = window.innerHeight;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.id = '__annot';
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none';
    document.body.appendChild(svg); // in the page first, so the words can be measured
    const el = (tag, attrs, parent = svg) => {
      const n = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      parent.appendChild(n);
      return n;
    };
    const defs = el('defs', {});
    const marker = el('marker', { id: 'head', viewBox: '0 0 10 10', refX: '7', refY: '5', markerWidth: '4', markerHeight: '4', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', fill: COLOR }, marker);

    const rectOf = (sel) => {
      const node = document.querySelector(sel);
      if (!node) throw new Error(`annotate: nothing matches ${sel}`);
      const r = node.getBoundingClientRect();
      // Kept inside the frame, so a full-width element still shows all four sides.
      const x = Math.max(STROKE / 2 + 2, r.left - PAD);
      const y = Math.max(STROKE / 2 + 2, r.top - PAD);
      const right = Math.min(W - STROKE / 2 - 2, r.right + PAD);
      const bottom = Math.min(H - STROKE / 2 - 2, r.bottom + PAD);
      return { x, y, w: right - x, h: bottom - y };
    };

    for (const it of items) {
      if (it.tap) {
        const r = rectOf(it.tap);
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        el('circle', { cx, cy, r: 34, fill: 'rgba(234,88,12,0.28)', stroke: COLOR, 'stroke-width': STROKE });
        continue;
      }
      const r = rectOf(it.box);
      el('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 14, fill: 'none', stroke: COLOR, 'stroke-width': STROKE });
      if (!it.label) continue;

      // The label: white words on an orange pill, measured once laid out.
      const g = el('g', {});
      const text = el('text', { 'font-family': 'DejaVu Sans, Arial, sans-serif', 'font-size': FONT, 'font-weight': 700, fill: '#fff' }, g);
      text.textContent = it.label;
      const tw = text.getComputedTextLength();
      const lw = tw + 48;
      const lh = FONT + 34;
      const gap = it.gap ?? 70;
      const cx = r.x + r.w / 2;
      const cy = r.y + r.h / 2;
      let lx; let ly; let from; let to;
      if (it.side === 'above') { lx = cx - lw / 2; ly = r.y - gap - lh; from = [cx, ly + lh]; to = [cx, r.y - 4]; }
      else if (it.side === 'left') { lx = r.x - gap - lw; ly = cy - lh / 2; from = [lx + lw, cy]; to = [r.x - 4, cy]; }
      else if (it.side === 'right') { lx = r.x + r.w + gap; ly = cy - lh / 2; from = [lx, cy]; to = [r.x + r.w + 4, cy]; }
      else { lx = cx - lw / 2; ly = r.y + r.h + gap; from = [cx, ly]; to = [cx, r.y + r.h + 4]; }
      if (it.dx) { lx += it.dx; from[0] += it.dx; }
      // Kept inside the frame; the arrow then starts from wherever the label landed.
      const clampedX = Math.max(12, Math.min(W - lw - 12, lx));
      const clampedY = Math.max(12, Math.min(H - lh - 12, ly));
      from = [from[0] + (clampedX - lx), from[1] + (clampedY - ly)];
      lx = clampedX; ly = clampedY;
      el('line', { x1: from[0], y1: from[1], x2: to[0], y2: to[1], stroke: COLOR, 'stroke-width': STROKE, 'stroke-linecap': 'round', 'marker-end': 'url(#head)' }, svg);
      const pill = el('rect', { x: lx, y: ly, width: lw, height: lh, rx: lh / 2, fill: COLOR, stroke: '#fff', 'stroke-width': 4 });
      svg.appendChild(g); // the words above the pill
      svg.insertBefore(pill, g);
      text.setAttribute('x', lx + 24);
      text.setAttribute('y', ly + lh / 2 + FONT * 0.36);
    }
  }, { items, COLOR, FONT, STROKE, PAD });
}

export async function clearAnnotations(page) {
  await page.evaluate(() => document.getElementById('__annot')?.remove());
}
