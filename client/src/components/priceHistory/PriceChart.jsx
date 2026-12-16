import React, { useEffect, useMemo, useRef, useState } from 'react';
import { dayNumber, dayFromNumber, fmtDay, peso, valueOn } from '../../utils/priceHistory.js';

// The Price history graph, drawn by hand as SVG: no chart library, nothing loaded from
// the network. A price holds until it changes, so every line is drawn as steps. A dot
// marks each day a price was set; free goods are a triangle on their day along the
// bottom. Touching the graph (or the arrow keys) picks the nearest day something
// happened, and the numbers held that day are written out under it.
//
// Three series, each told apart by colour AND by line pattern and dot shape, so none
// depends on colour alone. The colours pass the categorical palette checks on white
// (CVD separation, normal-vision floor, 3:1 against the surface).

export const SERIES = {
  msrp:       { label: 'MSRP',            color: '#1f6fc8', dash: '',      shape: 'circle' },
  discounted: { label: 'Discounted MSRP', color: '#c4520f', dash: '7 5',   shape: 'square' },
  our:        { label: 'Our price',       color: '#00806a', dash: '2 4',   shape: 'diamond' },
};
const FREE_COLOR = '#334155'; // slate-700

const MARGIN = { top: 16, right: 20, bottom: 36, left: 76 };
const HEIGHT = 260;

function niceStep(range, count) {
  const raw = range / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

function Marker({ shape, x, y, color, r = 5 }) {
  const common = { fill: color, stroke: '#ffffff', strokeWidth: 2 };
  if (shape === 'square') return <rect x={x - r} y={y - r} width={r * 2} height={r * 2} rx={1.5} {...common} />;
  if (shape === 'diamond') return <path d={`M${x} ${y - r - 1}L${x + r + 1} ${y}L${x} ${y + r + 1}L${x - r - 1} ${y}Z`} {...common} />;
  return <circle cx={x} cy={y} r={r} {...common} />;
}

export function LegendSwatch({ series }) {
  const s = SERIES[series];
  return (
    <svg width="34" height="14" aria-hidden="true" className="shrink-0">
      <line x1="1" y1="7" x2="33" y2="7" stroke={s.color} strokeWidth="2.5" strokeDasharray={s.dash || undefined} />
      <Marker shape={s.shape} x={17} y={7} color={s.color} r={4} />
    </svg>
  );
}

function FreeTriangle({ x, y, size = 7 }) {
  return <path d={`M${x} ${y - size}L${x + size} ${y + size * 0.7}L${x - size} ${y + size * 0.7}Z`}
               fill={FREE_COLOR} stroke="#ffffff" strokeWidth="1.5" />;
}

/**
 * @param {object} history   from productHistory()/articleHistory() in utils/priceHistory.js
 * @param {string} [title]   read out to a screen reader
 */
export default function PriceChart({ history, title = 'Price history' }) {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(640);
  const [picked, setPicked] = useState(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => { const w = el.clientWidth; if (w > 0) setWidth(w); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const series = useMemo(() => Object.entries(history.series)
    .filter(([, s]) => s && (s.initial !== null || s.steps.length))
    .map(([key, s]) => ({ key, ...s })), [history]);

  const x0 = dayNumber(history.domain.start);
  const x1 = Math.max(dayNumber(history.domain.end), x0 + 1);

  const values = series.flatMap((s) => [s.initial, ...s.steps.map((p) => p.cents)]).filter((v) => v !== null && v !== undefined);
  let lo = values.length ? Math.min(...values) : 0;
  let hi = values.length ? Math.max(...values) : 100;
  if (hi === lo) { lo -= Math.max(1000, lo * 0.05); hi += Math.max(1000, hi * 0.05); }
  const pad = (hi - lo) * 0.12;
  lo -= pad; hi += pad;
  const step = niceStep(hi - lo, 4);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  if (lo < 0) lo = 0;

  const innerW = Math.max(width - MARGIN.left - MARGIN.right, 60);
  const innerH = HEIGHT - MARGIN.top - MARGIN.bottom;
  const sx = (day) => MARGIN.left + ((dayNumber(day) - x0) / (x1 - x0)) * innerW;
  const sy = (c) => MARGIN.top + (1 - (c - lo) / (hi - lo)) * innerH;
  const right = MARGIN.left + innerW;
  const bottom = MARGIN.top + innerH;

  const yTicks = [];
  for (let v = lo; v <= hi + 0.5; v += step) yTicks.push(v);

  // About one date label per 110px, always the two ends.
  const xCount = Math.max(2, Math.min(6, Math.floor(innerW / 110)));
  const xTicks = Array.from({ length: xCount }, (_, i) => dayFromNumber(Math.round(x0 + ((x1 - x0) * i) / (xCount - 1))));
  const showYear = history.domain.start.slice(0, 4) !== history.domain.end.slice(0, 4);

  const pathFor = (s) => {
    const pts = [];
    let cur = s.initial;
    if (cur !== null && cur !== undefined) pts.push([MARGIN.left, sy(cur)]);
    for (const p of s.steps) {
      const x = sx(p.day);
      if (cur !== null && cur !== undefined) pts.push([x, sy(cur)]);
      pts.push([x, sy(p.cents)]);
      cur = p.cents;
    }
    if (cur !== null && cur !== undefined) pts.push([right, sy(cur)]);
    return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  };

  // Days something happened, oldest first — what a touch snaps to.
  const eventDays = useMemo(() => [...new Set(history.events.map((e) => e.day))].sort(), [history]);
  const pickedDay = picked && eventDays.includes(picked) ? picked : null;

  const pickAt = (clientX) => {
    if (!eventDays.length) return;
    const box = wrapRef.current?.querySelector('svg')?.getBoundingClientRect();
    const scale = box && box.width ? width / box.width : 1;
    const x = box ? (clientX - box.left) * scale : clientX;
    let best = eventDays[0];
    for (const d of eventDays) if (Math.abs(sx(d) - x) < Math.abs(sx(best) - x)) best = d;
    setPicked(best);
  };

  const onKeyDown = (e) => {
    if (!eventDays.length) return;
    const i = pickedDay ? eventDays.indexOf(pickedDay) : eventDays.length;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setPicked(eventDays[Math.max(0, i - 1)]); }
    if (e.key === 'ArrowRight') { e.preventDefault(); setPicked(eventDays[Math.min(eventDays.length - 1, pickedDay ? i + 1 : eventDays.length - 1)]); }
    if (e.key === 'Escape') setPicked(null);
  };

  const dayEvents = pickedDay ? history.events.filter((e) => e.day === pickedDay) : [];
  const freeOnDay = dayEvents.filter((e) => e.kind === 'free');

  return (
    <div data-testid="price-chart">
      <ul className="flex flex-wrap gap-x-5 gap-y-2 mb-2" aria-label="What the lines are">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-2 text-base text-slate-800">
            <LegendSwatch series={s.key} /> {SERIES[s.key].label}
          </li>
        ))}
        {history.frees.length > 0 && (
          <li className="flex items-center gap-2 text-base text-slate-800">
            <svg width="18" height="16" aria-hidden="true"><FreeTriangle x={9} y={9} size={6} /></svg> Free goods
          </li>
        )}
      </ul>

      <div ref={wrapRef} className="w-full">
        <svg
          width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img"
          aria-label={`${title}. Touch the graph, or use the arrow keys, to read the prices on a day.`}
          tabIndex={0} onKeyDown={onKeyDown}
          onPointerDown={(e) => pickAt(e.clientX)}
          className="block touch-pan-y rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          data-testid="price-chart-svg"
        >
          <rect x={MARGIN.left} y={MARGIN.top} width={innerW} height={innerH} fill="#ffffff" />
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={MARGIN.left} x2={right} y1={sy(v)} y2={sy(v)} stroke="#e2e8f0" strokeWidth="1" />
              <text x={MARGIN.left - 8} y={sy(v)} dy="0.35em" textAnchor="end" fontSize="14" fill="#475569"
                    className="tabular-nums">
                {peso(v).replace(/\.00$/, '')}
              </text>
            </g>
          ))}
          <line x1={MARGIN.left} x2={right} y1={bottom} y2={bottom} stroke="#94a3b8" strokeWidth="1" />
          {xTicks.map((d, i) => (
            <text key={`${d}-${i}`} x={sx(d)} y={bottom + 22} fontSize="14" fill="#475569"
                  textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}>
              {fmtDay(d, { year: showYear })}
            </text>
          ))}

          {pickedDay && (
            <line x1={sx(pickedDay)} x2={sx(pickedDay)} y1={MARGIN.top} y2={bottom}
                  stroke="#0f172a" strokeWidth="1.5" data-testid="price-chart-cursor" />
          )}

          {series.map((s) => (
            <path key={s.key} d={pathFor(s)} fill="none" stroke={SERIES[s.key].color} strokeWidth="2.5"
                  strokeDasharray={SERIES[s.key].dash || undefined} strokeLinejoin="round"
                  data-testid="price-chart-line" data-series={s.key} />
          ))}
          {series.map((s) => s.steps.map((p) => (
            <g key={`${s.key}-${p.day}`} data-testid="price-chart-point" data-series={s.key} data-day={p.day} data-cents={p.cents}>
              <Marker shape={SERIES[s.key].shape} x={sx(p.day)} y={sy(p.cents)} color={SERIES[s.key].color}
                      r={pickedDay === p.day ? 6.5 : 5} />
            </g>
          )))}
          {history.frees.map((f) => (
            <g key={`free-${f.deliveryId}-${f.articleKey}`} data-testid="price-chart-free" data-day={f.day} data-cases={f.cases}>
              <FreeTriangle x={sx(f.day)} y={bottom - 10} />
            </g>
          ))}
        </svg>
      </div>

      <div className="mt-2 min-h-[48px] rounded-lg border border-slate-300 bg-slate-50 px-4 py-3" aria-live="polite"
           data-testid="price-chart-readout">
        {pickedDay ? (
          <>
            <p className="text-base font-semibold text-slate-900">{fmtDay(pickedDay)}</p>
            <dl className="mt-1 space-y-1 max-w-sm">
              {series.map((s) => {
                const v = valueOn(s, pickedDay);
                return (
                  <div key={s.key} className="flex items-center gap-2 min-w-0" data-testid="price-chart-readout-row" data-series={s.key}>
                    <LegendSwatch series={s.key} />
                    <dt className="text-base text-slate-700">{SERIES[s.key].label}</dt>
                    <dd className="ml-auto text-base font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {v === null || v === undefined ? '—' : peso(v)}
                    </dd>
                  </div>
                );
              })}
            </dl>
            {freeOnDay.length > 0 && (
              <p className="mt-1 text-base text-slate-800">
                Free goods, {freeOnDay.reduce((n, f) => n + f.cases, 0)} {freeOnDay.reduce((n, f) => n + f.cases, 0) === 1 ? 'case' : 'cases'}
              </p>
            )}
          </>
        ) : (
          <p className="text-base text-slate-700">Touch the graph to read the prices on a day.</p>
        )}
      </div>
    </div>
  );
}
