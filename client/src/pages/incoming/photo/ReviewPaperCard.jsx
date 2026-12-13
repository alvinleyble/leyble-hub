import React, { useId, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import FormField from '../../../components/ui/FormField';
import { formatPeso } from '../../../utils/money';
import { toCentavos } from '../../../utils/sivTotals.js';
import { TotalCheck } from '../SivTotals';
import {
  emptyLine, filledLines, formAmount, formTotals, removeLine as removeFormLine, stockedCases, validateReturned, withFullRows,
} from '../sivForm.js';
import ReturnsSection from '../ReturnsSection';
import AmountToPay from '../AmountToPay';
import { plural } from '../truckloadStatus.js';
import Spinner from '../../../components/ui/Spinner';
import { fieldName, lineWorkedOut } from './reviewMarks.js';
import { SECOND_WAITS } from './photoSession.js';
import PriceMark from '../../../components/priceHistory/PriceMark.jsx';
import useMarkHistory from '../../../components/priceHistory/useMarkHistory.js';
import { lineMark } from '../../../utils/priceHistory.js';

// One SIV as read from its photos, on the review screen: its Delivery No large and its
// Total, for a glance at the paper, then its marks — each value that could not be read
// with its own box right under it — and Returns, where what went back is typed.
// "Show and edit every value" opens the values the yardstick reads (Load No, payment
// terms, each item's cases, price and cash discount, Containers, Total). The printed
// sums (item Amount, Discount amount, Sub Total, Products, Discount, the EMPTIES block)
// are still read and kept, and show only when the printed Total does not add up. An
// item's Amount and Discount amount show worked out from its cases, price and discount,
// as labels, with the paper's own figure beside them only when it differs.

const INPUT = `w-full h-12 px-3 border rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const OK = 'border-slate-300';
const FLAG = 'border-amber-500 bg-amber-50';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';
const peso = (cents) => formatPeso(cents / 100);
const centsOf = (v) => { try { return toCentavos(v) ?? 0; } catch { return 0; } };

const LEVEL_STYLE = {
  fix:   'border-amber-500 bg-amber-50 text-amber-950',
  check: 'border-amber-500 bg-amber-50 text-amber-950',
  warn:  'border-slate-400 bg-slate-50 text-slate-800',
  info:  'border-blue-300 bg-blue-50 text-blue-950',
};

function Cell({ label, value, onChange, flagged, inputMode = 'numeric', type = 'text', className = '', testId, right = false, hint }) {
  return (
    <FormField label={label} className={className} hint={hint}>
      <input
        type={type} inputMode={type === 'text' ? inputMode : undefined} value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} ${flagged ? FLAG : OK} ${right ? 'text-right tabular-nums' : ''}`}
        aria-invalid={flagged ? 'true' : undefined} data-testid={testId}
      />
    </FormField>
  );
}

// An item's Amount or Discount amount: worked out from its cases, price and discount, so
// a label, never a box. The paper's own figure shows under it only when it was read and
// differs — that points at the cases, price or discount to fix.
function WorkedOut({ label, cents, paper, testId }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <p id={id} className="text-sm font-semibold text-slate-700">{label}</p>
      <p aria-labelledby={id} data-testid={testId}
         className="h-12 flex items-center justify-end px-3 text-base font-semibold text-slate-900 tabular-nums whitespace-nowrap">
        {cents === null ? '—' : peso(cents)}
      </p>
      {paper !== null && (
        <p className="flex flex-wrap justify-end gap-x-1 px-3 text-base font-semibold text-amber-900 tabular-nums" data-testid={`${testId}-paper`}>
          <span>Paper:</span> <span className="whitespace-nowrap">{peso(paper)}</span>
        </p>
      )}
    </div>
  );
}

/** The marks of one paper, each with what can be done about it. */
export function MarkList({ marks, onAccept, onChoose = () => {} }) {
  const shown = marks.filter((m) => !m.fixed);
  if (!shown.length) return null;
  return (
    <ul className="space-y-2" data-testid="review-marks">
      {shown.map((m) => (
        <li key={m.id} className={`p-3 rounded-lg border ${m.resolved && m.level !== 'warn' && m.level !== 'info' ? 'border-slate-300 bg-white text-slate-700' : LEVEL_STYLE[m.level]}`}
            data-testid="review-mark" data-mark={m.type} data-level={m.level} data-resolved={m.resolved ? 'yes' : 'no'}>
          <div className="flex items-start gap-2">
            <NavIcon name={m.resolved && m.level !== 'warn' && m.level !== 'info' ? 'check' : 'warning'} className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="text-base min-w-0 break-words">
              {m.text}
              {m.accepted && <span className="font-semibold"> Accepted.</span>}
            </p>
          </div>
          {m.choices?.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2" data-testid="review-mark-choices">
              {m.choices.map((c) => (
                <Button key={c} size="sm" variant="secondary" className="tabular-nums" onClick={() => onChoose(m.fields[0], c)}
                        data-testid="review-mark-choice">
                  {c}
                </Button>
              ))}
            </div>
          )}
          {m.accept && (
            <div className="mt-2 flex justify-end">
              <Button size="sm" variant="secondary" onClick={() => onAccept(m.id, !m.accepted)} data-testid="review-mark-accept">
                {m.accepted ? 'Undo' : m.accept}
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function StatusPill({ view }) {
  const { paper, leftOut, blocking } = view;
  let tone = 'bg-green-100 text-green-800 border-green-300';
  let text = 'Clean'; // what Confirm enters (photoSession.js isClean)
  if (paper.entered) { tone = 'bg-green-100 text-green-800 border-green-300'; text = paper.entered.synced ? 'Entered' : 'Saved · waiting to sync'; }
  else if (leftOut) { tone = 'bg-slate-100 text-slate-700 border-slate-400'; text = 'Left out'; }
  else if (paper.error) { tone = 'bg-red-50 text-red-800 border-red-300'; text = 'Not saved'; }
  else if (SECOND_WAITS.has(paper.second?.state)) { tone = 'bg-slate-100 text-slate-800 border-slate-400'; text = 'Waiting'; }
  else if (blocking.length) { tone = 'bg-amber-100 text-amber-900 border-amber-400'; text = `${plural(blocking.length, 'thing')} to check`; }
  else if (view.dayWaiting) { tone = 'bg-amber-100 text-amber-900 border-amber-400'; text = 'Day to pick'; }
  return (
    <span className={`inline-flex px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap ${tone}`} data-testid="review-paper-status">
      {text}
    </span>
  );
}

// The second reading of a paper's pages is not in yet: the paper is not entered until it
// is. With no connection it is sent by itself when the line is back; a reason it stopped
// is said in a few words, and asked again only when the person taps Try again.
export const SECOND_WAITING_TEXT = 'Waiting for the second reading.';
export const SECOND_STOPPED_TEXT = {
  limit: 'Waiting: this month\'s limit for the second reader is reached.',
  key_refused: 'Waiting: the second reader refused the key.',
  unusable: 'Waiting: the second reader\'s answer could not be used.',
  too_large: 'Waiting: a photo is larger than 10 MB. Take it again.',
};

function SecondWaiting({ second, onRetry }) {
  const stopped = second.state === 'stopped';
  return (
    <div className="flex flex-wrap items-center justify-between gap-2" role="status" data-testid="review-second-waiting"
         data-state={second.state} data-why={second.why || ''}>
      <p className={`flex items-start gap-2 text-base font-semibold ${stopped ? 'text-amber-900' : 'text-slate-800'}`}>
        {stopped ? <NavIcon name="warning" className="w-5 h-5 mt-0.5 shrink-0 text-amber-700" /> : <Spinner size="sm" />}
        <span>{stopped ? (SECOND_STOPPED_TEXT[second.why] || SECOND_STOPPED_TEXT.unusable) : SECOND_WAITING_TEXT}</span>
      </p>
      {stopped && (
        <Button size="sm" variant="secondary" onClick={onRetry} data-testid="review-second-retry">Try again</Button>
      )}
    </div>
  );
}

// A photo under SMALL_LONG_SIDE (textReader.js) is read like any other; its paper says,
// in one plain line, to check the figures against the paper. Nothing is blocked by it.
export const SMALL_PHOTO_TEXT = 'The photo is small. Check the figures against the paper.';

function SmallPhotoNote() {
  return (
    <p className="flex items-start gap-2 text-base text-amber-900 font-semibold" data-testid="review-small-photo">
      <NavIcon name="warning" className="w-5 h-5 mt-0.5 shrink-0 text-amber-700" />
      <span>{SMALL_PHOTO_TEXT}</span>
    </p>
  );
}

const pagesText = (pages) => {
  const of = pages.find((p) => p.of)?.of;
  const ns = pages.map((p) => p.n).filter(Boolean);
  if (!of) return plural(pages.length, 'photo');
  return `${ns.length > 1 ? 'Pages' : 'Page'} ${ns.join(' and ')} of ${of}`;
};

// The values a "could not be read" mark can point at, each typed in place under it.
const INLINE_HEADER = new Set(['load_no', 'payment_terms_days', 'printed_total', 'containers_amount', 'invoice_date']);
const INLINE_LINE = new Set(['article_no', 'cases', 'unit_price', 'discount_per_case']);
const DECIMAL = new Set(['printed_total', 'containers_amount', 'unit_price', 'discount_per_case']);
const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * @param {object}   view         { paper, marks, leftOut, blocking } from reviewState
 * @param {Function} onPaper      (paper → paper) change this paper
 * @param {Function} onAccept     (markId, accepted)
 * @param {Map}      productById
 * @param {Function} onAnswer     open the match question
 * @param {Function} onChangeMatch (line)
 * @param {Function} onPhotos     open this paper's photos
 * @param {ReactNode} actions     extra actions (move / keep / leave out)
 * @param {boolean}  [smallPhoto] a photo of this paper is under SMALL_LONG_SIDE
 * @param {Map}      [sizes]      the remembered sizes of empties (migration 055)
 * @param {Function} [onSizes]    (sizes) a size was added
 * @param {string}   [truckDay]   the day the truck came ('YYYY-MM-DD'): what the amount's
 *                                due date counts from, and what each item's "up or down
 *                                since last time" mark is dated against
 * @param {Function} [onChoose]   (fieldId, value) a value tapped on a "check it on the paper" mark
 * @param {Function} [onRetry]    ask the second reader again (it stopped, and said why)
 */
export function SivReviewCard({
  view, onPaper, onAccept, productById, onAnswer, onChangeMatch, onPhotos, actions,
  sizes = new Map(), onSizes = () => {}, truckDay = null, smallPhoto = false,
  onChoose = () => {}, onRetry = () => {},
}) {
  const { paper, marks } = view;
  const locked = Boolean(paper.entered);
  // The printed sums show only when the printed Total is there and does not add up.
  const showSums = marks.some((m) => m.id === 'sum:total');
  const [open, setOpen] = useState(() => view.blocking.some((m) => m.type === 'sum'));
  const markHistory = useMarkHistory();
  const flagged = new Set(marks.filter((m) => !m.resolved && m.level !== 'info').flatMap((m) => m.fields));
  const form = withFullRows(paper.form);
  // Boxes typed in place under the marks, while the card is closed.
  const inline = open || locked ? [] : [...new Set(marks
    .filter((m) => !m.resolved && (m.type === 'unread' || m.type === 'form' || m.type === 'differ'))
    .flatMap((m) => m.fields))]
    .filter((id) => {
      const [scope, key, f] = id.split(':');
      if (scope === 'line') return INLINE_LINE.has(f) && form.lines.some((l) => l._key === key);
      return INLINE_HEADER.has(id);
    });
  const totals = formTotals(form);
  const cases = filledLines(form).reduce((n, l) => n + (Number(l.cases) || 0), 0);
  // What went back is typed here, never read from the photo; the amount follows it.
  const amount = formAmount(form, truckDay || form.received_at);
  const returnsErrors = validateReturned(form, {});

  const setForm = (field) => (value) => onPaper((p) => ({ ...p, form: { ...p.form, [field]: value } }));
  const setLine = (key, field) => (value) => onPaper((p) => ({
    ...p, form: { ...p.form, lines: p.form.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l)) },
  }));
  const setEmpties = (key, field) => (value) => onPaper((p) => ({
    ...p, form: { ...p.form, empties: p.form.empties.map((e) => (e._key === key ? { ...e, [field]: value } : e)) },
  }));
  const setPrinted = (field) => (value) => onPaper((p) => ({ ...p, printed: { ...p.printed, [field]: value } }));
  const addLine = () => onPaper((p) => ({ ...p, form: { ...p.form, lines: [...p.form.lines, emptyLine()] } }));
  const removeLine = (key) => onPaper((p) => ({ ...p, form: removeFormLine(p.form, key) }));
  const inlineCell = (id) => {
    const [scope, key, f] = id.split(':');
    const field = scope === 'line' ? f : id;
    const value = scope === 'line' ? form.lines.find((l) => l._key === key)?.[f] : form[id];
    const onChange = scope === 'line'
      ? (v) => setLine(key, f)(f === 'discount_per_case' ? v.replace(/^[-−]\s*/, '') : v)
      : setForm(id);
    return (
      <Cell key={id} label={capital(fieldName(paper, id))} value={value} onChange={onChange} flagged
            type={field === 'invoice_date' ? 'date' : 'text'}
            inputMode={DECIMAL.has(field) ? 'decimal' : 'numeric'} right={DECIMAL.has(field)}
            testId={`review-fix-${field.replace(/_/g, '-')}`} />
    );
  };

  return (
    <article className={`rounded-xl border-2 bg-white overflow-hidden ${view.blocking.length && !view.leftOut && !locked ? 'border-amber-400' : 'border-slate-300'}`}
             data-testid="review-siv" data-delivery-no={form.delivery_no}>
      <div className="px-4 py-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className={SECTION_TITLE}>SIV · Delivery No</p>
            {locked ? (
              <p className="text-3xl font-bold tabular-nums text-slate-900 break-all">{form.delivery_no || '—'}</p>
            ) : (
              <input
                type="text" inputMode="numeric" value={form.delivery_no} onChange={(e) => setForm('delivery_no')(e.target.value)}
                aria-label="Delivery No" data-testid="review-delivery-no"
                className={`mt-1 w-full max-w-[16rem] h-14 px-3 border-2 rounded-lg text-3xl font-bold tabular-nums tracking-wide
                            focus:outline-none focus:ring-2 focus:ring-blue-600 ${flagged.has('delivery_no') ? FLAG : 'border-slate-300'}`}
              />
            )}
            <p className="mt-1 text-base text-slate-700">
              {[form.load_no ? `Load No ${form.load_no}` : 'Load No not read', plural(cases, 'case'), pagesText(paper.pages || [])].join(' · ')}
            </p>
          </div>
          <div className="flex flex-col items-start sm:items-end gap-2">
            <StatusPill view={view} />
            {totals.printed !== null && (
              <p className="text-lg font-bold tabular-nums text-slate-900 whitespace-nowrap">{peso(totals.printed)}</p>
            )}
          </div>
        </div>

        {paper.error && <p role="alert" className="text-base text-red-700 font-medium">{paper.error}</p>}
        {smallPhoto && !locked && <SmallPhotoNote />}
        {!locked && !view.leftOut && SECOND_WAITS.has(paper.second?.state) && <SecondWaiting second={paper.second} onRetry={onRetry} />}
        {!locked && <MarkList marks={marks} onAccept={onAccept} onChoose={onChoose} />}
        {inline.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="review-fix">{inline.map(inlineCell)}</div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="review-siv-toggle">
            {open ? 'Hide the values' : (locked ? 'Show the values' : 'Show and edit every value')}
          </Button>
          <Button size="sm" variant="secondary" onClick={onPhotos} data-testid="review-siv-photos">
            <NavIcon name="photo" className="w-5 h-5" /> {plural(paper.pageIds.length, 'photo')}
          </Button>
          {!locked && actions}
        </div>
      </div>

      <section className="px-4 py-4 border-t border-slate-300" data-testid="review-returns">
        <p className={`${SECTION_TITLE} mb-3`}>Returns — what went back on the truck</p>
        <ReturnsSection form={form} locked={locked} sizes={sizes} onSizes={onSizes} errors={returnsErrors}
                        onForm={(fn) => onPaper((p) => ({ ...p, form: fn(p.form) }))} />
      </section>
      <section className="px-4 py-4 border-t border-slate-300" data-testid="review-amount">
        <p className={`${SECTION_TITLE} mb-3`}>What the AR should ask</p>
        <AmountToPay result={amount} truckDay={truckDay || form.received_at} terms={form.payment_terms_days} />
      </section>

      {open && (
        <fieldset disabled={locked} className="border-t border-slate-300">
          <section className="px-4 py-4 grid grid-cols-2 gap-3">
            <Cell label="Load No" value={form.load_no} onChange={setForm('load_no')} flagged={flagged.has('load_no')} testId="review-load-no" />
            <Cell label="Payment terms (days)" value={form.payment_terms_days} onChange={setForm('payment_terms_days')} flagged={flagged.has('payment_terms_days')} testId="review-terms" />
          </section>

          <section className="px-4 py-4 border-t border-slate-300">
            <p className={`${SECTION_TITLE} mb-3`}>Items</p>
            <div className="space-y-4">
              {form.lines.map((l, i) => {
                const f = (name) => flagged.has(`line:${l._key}:${name}`);
                const product = productById.get(String(l.product_id));
                const into = stockedCases(l);
                return (
                  <div key={l._key} className="p-3 rounded-lg border border-slate-300 bg-slate-50" data-testid="review-line">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <p className="text-base font-semibold text-slate-900">Item {i + 1}</p>
                      {!locked && (
                        <button type="button" onClick={() => removeLine(l._key)} aria-label={`Remove item ${i + 1}`}
                                className="w-12 h-12 flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50
                                           focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                          <NavIcon name="close" className="w-6 h-6" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <Cell label="Article No" value={l.article_no} onChange={setLine(l._key, 'article_no')} flagged={f('article_no')} testId="review-article-no" />
                      {String(l.description || '').trim()
                        ? <p className="col-span-2 sm:col-span-3 self-end pb-3 text-base text-slate-800 break-words" data-testid="review-description">{l.description}</p>
                        : <span className="hidden sm:block sm:col-span-3" />}
                      <Cell label="Cases" value={l.cases} onChange={setLine(l._key, 'cases')} flagged={f('cases')} testId="review-cases" />
                      <Cell label="Price / case (₱)" inputMode="decimal" right value={l.unit_price} onChange={setLine(l._key, 'unit_price')} flagged={f('unit_price')} testId="review-unit-price" />
                      <Cell label="Discount / case (₱)" inputMode="decimal" right value={l.discount_per_case}
                            onChange={(v) => setLine(l._key, 'discount_per_case')(v.replace(/^[-−]\s*/, ''))} flagged={f('discount_per_case')} testId="review-discount" />
                      {showSums && (() => {
                        const w = lineWorkedOut(l, paper.printed.lines[l._key]);
                        return (
                          <>
                            <WorkedOut label="Amount" cents={w.amount} paper={w.amountDiffers ? w.paperAmount : null} testId="review-line-amount" />
                            <WorkedOut label="Discount amount" cents={w.discAmount === null ? null : -w.discAmount}
                                       paper={w.discAmountDiffers ? -w.paperDiscAmount : null} testId="review-line-disc-amount" />
                          </>
                        );
                      })()}
                    </div>
                    <div className="mt-3 flex flex-col items-start sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 min-h-[48px]" data-testid="review-line-product">
                      {product ? (
                        <p className="text-base text-slate-800 min-w-0 break-words">
                          Our product: <span className="font-semibold">{product.sku ? `${product.sku} · ` : ''}{product.name}</span>
                          {l.match_source === 'asked' && <span className="text-sm text-slate-600"> (new match)</span>}
                          {l.match_source === 'changed' && <span className="text-sm text-slate-600"> (changed)</span>}
                        </p>
                      ) : String(l.article_no || '').trim() ? (
                        <p className="text-base text-amber-900 min-w-0">New article — which of our products is it?</p>
                      ) : <span />}
                      {!locked && String(l.article_no || '').trim() && (
                        product
                          ? <Button size="sm" variant="ghost" className="-ml-4 sm:ml-0 text-blue-800 underline" onClick={() => onChangeMatch(l)}>Change</Button>
                          : <Button size="sm" variant="secondary" onClick={onAnswer} data-testid="review-answer-match">Answer</Button>
                      )}
                    </div>
                    {(() => {
                      const mark = lineMark(markHistory?.history, l, truckDay || form.received_at, markHistory?.unknownKeys);
                      return mark ? <div className="mb-2"><PriceMark change={mark} testId="review-price-mark" /></div> : null;
                    })()}
                    {Number.isInteger(Number(l.cases)) && Number(l.cases) > 0 && (
                      <p className="text-base text-slate-700">Into stock: <span className="font-semibold tabular-nums">{into}</span> {into === 1 ? 'case' : 'cases'}</p>
                    )}
                  </div>
                );
              })}
            </div>
            {!locked && <Button variant="secondary" size="sm" className="mt-3" onClick={addLine}>+ Add item</Button>}
          </section>

          {showSums && form.empties.length > 0 && (
            <section className="px-4 py-4 border-t border-slate-300">
              <p className={`${SECTION_TITLE} mb-3`}>Empties</p>
              <div className="space-y-3">
                {form.empties.map((e, i) => {
                  const f = (name) => flagged.has(`empties:${e._key}:${name}`);
                  return (
                    <div key={e._key} className="grid grid-cols-3 sm:grid-cols-6 gap-3 p-3 rounded-lg border border-slate-300" data-testid="review-empties">
                      <Cell label={`Code (row ${i + 1})`} value={e.code} onChange={setEmpties(e._key, 'code')} />
                      <Cell label="DEL" value={e.delivered} onChange={setEmpties(e._key, 'delivered')} flagged={f('delivered')} />
                      <Cell label="RET" value={e.returned} onChange={setEmpties(e._key, 'returned')} flagged={f('returned')} />
                      <Cell label="NET" value={e.net} onChange={setEmpties(e._key, 'net')} flagged={f('net')} />
                      <Cell label="Deposit (₱)" inputMode="decimal" right value={e.deposit_per_case} onChange={setEmpties(e._key, 'deposit_per_case')} flagged={f('deposit_per_case')} />
                      <Cell label="Amount (₱)" inputMode="decimal" right value={e.amount} onChange={setEmpties(e._key, 'amount')} flagged={f('amount')} />
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-3 mt-3">
                <Cell label="Empties count" value={paper.printed.empties_count} onChange={setPrinted('empties_count')} flagged={flagged.has('empties_count')} />
                <Cell label="Empties amount (₱)" inputMode="decimal" right value={paper.printed.empties_amount} onChange={setPrinted('empties_amount')} flagged={flagged.has('empties_amount')} />
              </div>
            </section>
          )}

          <section className="px-4 py-4 border-t border-slate-300">
            <p className={`${SECTION_TITLE} mb-3`}>Transaction summary</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {showSums && (
                <>
                  <Cell label="Sub Total (cases)" value={paper.printed.sub_total_cases} onChange={setPrinted('sub_total_cases')} flagged={flagged.has('sub_total_cases')} testId="review-subtotal" />
                  <Cell label="Products (₱)" inputMode="decimal" right value={paper.printed.products} onChange={setPrinted('products')} flagged={flagged.has('products')} />
                  <Cell label="Discount (₱)" inputMode="decimal" right value={paper.printed.discount} onChange={(v) => setPrinted('discount')(v.replace(/^[-−]\s*/, ''))} flagged={flagged.has('discount')} />
                </>
              )}
              <Cell label="Containers (₱)" inputMode="decimal" right value={form.containers_amount} onChange={setForm('containers_amount')} flagged={flagged.has('containers_amount')} testId="review-containers" />
              <Cell label="Total as printed (₱)" inputMode="decimal" right value={form.printed_total} onChange={setForm('printed_total')} flagged={flagged.has('printed_total')} testId="review-printed-total" />
            </div>
            {showSums && (
              <p className="mt-3 text-base text-slate-700">
                Worked out: Products {peso(totals.products)} · Discount {peso(-totals.discount)} · Total {peso(totals.plain)}, or {peso(totals.withDeduction)} with the 1% deduction.
              </p>
            )}
            <TotalCheck totals={totals} />
          </section>
        </fieldset>
      )}
    </article>
  );
}

export { centsOf };
