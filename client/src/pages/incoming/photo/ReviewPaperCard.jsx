import React, { useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import FormField from '../../../components/ui/FormField';
import { formatPeso } from '../../../utils/money';
import { toCentavos } from '../../../utils/sivTotals.js';
import {
  emptyLine, filledLines, formAmount, formTotals, removeLine as removeFormLine, setEmptiesField, stockedCases,
  validateReturned, withFullRows,
} from '../sivForm.js';
import { EmptiesBlock, PaperSection, SummaryBlock, WorkedOut } from '../PaperSections.jsx';
import ReturnsSection from '../ReturnsSection';
import SuggestedReturns from './SuggestedReturns.jsx';
import { answerSuggestedRow, suggestReturns, takeSuggestedReturns } from './returnsSuggest.js';
import AmountToPay from '../AmountToPay';
import { plural } from '../truckloadStatus.js';
import Spinner from '../../../components/ui/Spinner';
import { fieldName, lineWorkedOut, readerNotes } from './reviewMarks.js';
import { SECOND_WAITS } from './photoSession.js';
import PriceMark from '../../../components/priceHistory/PriceMark.jsx';
import useMarkHistory from '../../../components/priceHistory/useMarkHistory.js';
import { lineMark } from '../../../utils/priceHistory.js';
import { keptUntilText, removedPhotoText } from './PaperPhotos.jsx';
import { ArStandingLine } from './ArStandingLine.jsx';

// One SIV as read from its photos, on the review screen: its Delivery No large and its
// Total, for a glance at the paper, then its marks — each value that could not be read
// with its own box right under it — and Returns, where what went back is typed, or
// suggested from the handwritten RETURNS box (or from the AR) for one tap to use
// (returnsSuggest.js, SuggestedReturns.jsx).
// "Show and edit every value" opens the rest of the paper, in the paper's own order
// (PaperSections.jsx, design standard Q17): the header values (Load No, payment terms),
// Items and Empties (pastel yellow), the Transaction summary (green); then Returns (red)
// and What the AR should ask, which always show. Only what is read off the paper is a
// box: each item's article, cases, price and discount a case; each EMPTIES row's code,
// DEL, RET and deposit; the Total as printed. Everything else is worked out by the
// yardstick (sivForm.js) and shown as a label — an item's Amount and Discount amount, an
// EMPTIES row's NET and Amount, Total Empties, Sub Total, Products, Discount, Containers,
// the Total — with the paper's own figure under it only when that was read and differs.

const INPUT = `w-full h-12 px-3 border rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const OK = 'border-slate-300';
const FLAG = 'border-2 border-amber-500 bg-amber-50';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';
const BAND = 'px-4 py-4 border-t border-slate-300';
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

/**
 * What was settled without asking (reviewMarks.js readerNotes): a value the second
 * reader concluded from the rest of the page, Containers 0 with no EMPTIES block, a
 * reading the paper cannot print. Plain notes, nothing to do.
 */
export function ReaderNotes({ notes }) {
  if (!notes.length) return null;
  return (
    <ul className="space-y-2" data-testid="review-reader-notes">
      {notes.map((n) => (
        <li key={n.id} className="p-3 rounded-lg border border-slate-300 bg-slate-50 text-slate-800"
            data-testid="review-reader-note" data-note={n.type}>
          <div className="flex items-start gap-2">
            <NavIcon name="check" className="w-5 h-5 shrink-0 mt-0.5 text-slate-600" />
            <p className="text-base min-w-0 break-words">{n.text}</p>
          </div>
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
  else if (paper.second?.state === 'stopped') { tone = 'bg-amber-100 text-amber-900 border-amber-400'; text = 'Second reading stopped'; }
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
// is. With no connection it is sent by itself when the line is back. One that STOPPED
// says why in a few words and offers two ways on: ask again (Try again), or go on
// without it, on the tablet's own reading (photoSession.js goOnWithoutSecond).
export const SECOND_WAITING_TEXT = 'Waiting for the second reading.';
export const SECOND_STOPPED_TEXT = {
  limit: 'The second reading stopped: this month\'s limit for the second reader is reached.',
  key_refused: 'The second reading stopped: the second reader refused the key.',
  unusable: 'The second reading stopped: the second reader could not read this photo.',
  too_large: 'The second reading stopped: a photo is larger than 10 MB. Take it again.',
};
export const GO_ON_TEXT = 'Go on without the second reading';
// Gone on without it: said in one line, with Try again still there.
export const ONE_READING_TEXT = 'This SIV has one reading only: the second reader could not read it. Check it against the paper.';
export const ONE_READING_RETRYING_TEXT = 'This SIV has one reading only. Asking the second reader again.';
// A page of an SIV whose other pages were read twice.
export const ONE_PAGE_READING_TEXT = 'A page of this SIV has one reading only: the second reader could not read it. Check that page against the paper.';

function SecondWaiting({ second, onRetry, onGoOn }) {
  const stopped = second.state === 'stopped';
  return (
    <div className="space-y-2" role="status" data-testid="review-second-waiting"
         data-state={second.state} data-why={second.why || ''}>
      <p className={`flex items-start gap-2 text-base font-semibold ${stopped ? 'text-amber-900' : 'text-slate-800'}`}>
        {stopped ? <NavIcon name="warning" className="w-5 h-5 mt-0.5 shrink-0 text-amber-700" /> : <Spinner size="sm" />}
        <span>{stopped ? (SECOND_STOPPED_TEXT[second.why] || SECOND_STOPPED_TEXT.unusable) : SECOND_WAITING_TEXT}</span>
      </p>
      {stopped && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={onRetry} data-testid="review-second-retry">Try again</Button>
          <Button size="sm" variant="secondary" onClick={onGoOn} data-testid="review-second-go-on">{GO_ON_TEXT}</Button>
        </div>
      )}
    </div>
  );
}

function OneReading({ second, onRetry }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2" role="status" data-testid="review-second-one"
         data-why={second.why || ''}>
      <p className="flex items-start gap-2 text-base font-semibold text-slate-800">
        {second.retrying ? <Spinner size="sm" /> : <NavIcon name="warning" className="w-5 h-5 mt-0.5 shrink-0 text-amber-700" />}
        <span>{second.retrying ? ONE_READING_RETRYING_TEXT : (second.state === 'both' ? ONE_PAGE_READING_TEXT : ONE_READING_TEXT)}</span>
      </p>
      {!second.retrying && (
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
const INLINE_EMPTIES = new Set(['delivered', 'returned', 'deposit_per_case']);
const DECIMAL = new Set(['printed_total', 'containers_amount', 'unit_price', 'discount_per_case', 'deposit_per_case']);
const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * @param {object}   view         { paper, marks, leftOut, blocking, ar } from reviewState
 * @param {Function} onPaper      (paper → paper) change this paper
 * @param {Function} onAccept     (markId, accepted)
 * @param {Map}      productById
 * @param {Function} onAnswer     open the match question
 * @param {Function} onChangeMatch (line)
 * @param {Function} onPhotos     open this paper's photos
 * @param {ReactNode} actions     extra actions (move / keep / leave out)
 * @param {boolean}  [smallPhoto] a photo of this paper is under SMALL_LONG_SIDE
 * @param {Map}      [sizes]      the remembered sizes of empties (migration 055)
 * @param {Map}      [deposits]   the remembered deposit of each EMPTIES code (migration 066)
 * @param {Function} [onSizes]    (sizes) a size was added
 * @param {string}   [truckDay]   the day the truck came ('YYYY-MM-DD'): what the amount's
 *                                due date counts from, and what each item's "up or down
 *                                since last time" mark is dated against
 * @param {Function} [onChoose]   (fieldId, value) a value tapped on a "check it on the paper" mark
 * @param {Function} [onRetry]    ask the second reader again (it stopped, and said why)
 * @param {Function} [onGoOn]     go on without a second reading that stopped
 * @param {string}   [keptUntil]  a paper not entered yet: the last day its photos are kept
 *                                ('YYYY-MM-DD', ADR 0023); it goes with them the day after
 * @param {boolean}  [photosRemoved] an entered paper whose photos are past their 14 days
 * @param {object}   [arCheck]    the AR as this device last read it: suggested Returns are
 *                                checked against its bill for this Delivery No
 */
export function SivReviewCard({
  view, onPaper, onAccept, productById, onAnswer, onChangeMatch, onPhotos, actions,
  sizes = new Map(), onSizes = () => {}, deposits = new Map(), truckDay = null, smallPhoto = false,
  onChoose = () => {}, onRetry = () => {}, onGoOn = () => {}, keptUntil = null, photosRemoved = false, arCheck = null,
}) {
  const { paper, marks } = view;
  const locked = Boolean(paper.entered);
  // A form the server gave no reading for (the website, `paper.typed`) opens to be typed.
  const [open, setOpen] = useState(() => view.blocking.some((m) => m.type === 'sum') || Boolean(paper.typed));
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
      if (scope === 'empties') return INLINE_EMPTIES.has(f) && form.empties.some((e) => e._key === key);
      return INLINE_HEADER.has(id);
    });
  const totals = formTotals(form);
  const cases = filledLines(form).reduce((n, l) => n + (Number(l.cases) || 0), 0);
  // What went back is typed here, or suggested from the photo and used with one tap
  // (never entered without it); the amount follows it.
  const amount = formAmount(form, truckDay || form.received_at);
  const suggestion = locked ? null : suggestReturns(paper, { sizes, arCheck, truckDay });
  const returnsErrors = validateReturned(form, {});

  const setForm = (field) => (value) => onPaper((p) => ({ ...p, form: { ...p.form, [field]: value } }));
  const setLine = (key, field) => (value) => onPaper((p) => ({
    ...p, form: { ...p.form, lines: p.form.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l)) },
  }));
  const setEmpties = (key, field) => (value) => onPaper((p) => ({
    ...p, form: { ...p.form, empties: p.form.empties.map((e) => (e._key === key ? setEmptiesField(e, field, value, deposits) : e)) },
  }));
  const onForm = (fn) => onPaper((p) => ({ ...p, form: fn(p.form) }));
  const addLine = () => onPaper((p) => ({ ...p, form: { ...p.form, lines: [...p.form.lines, emptyLine()] } }));
  const removeLine = (key) => onPaper((p) => ({ ...p, form: removeFormLine(p.form, key) }));
  const inlineCell = (id) => {
    const [scope, key, f] = id.split(':');
    const field = scope === 'line' || scope === 'empties' ? f : id;
    let value = form[id];
    let onChange = setForm(id);
    if (scope === 'line') {
      value = form.lines.find((l) => l._key === key)?.[f];
      onChange = (v) => setLine(key, f)(f === 'discount_per_case' ? v.replace(/^[-−]\s*/, '') : v);
    } else if (scope === 'empties') {
      value = form.empties.find((e) => e._key === key)?.[f];
      onChange = setEmpties(key, f);
    }
    return (
      <Cell key={id} label={capital(fieldName(paper, id))} value={value} onChange={onChange} flagged
            type={field === 'invoice_date' ? 'date' : 'text'}
            inputMode={DECIMAL.has(field) ? 'decimal' : 'numeric'} right={DECIMAL.has(field)}
            testId={`review-fix-${scope === 'empties' ? 'empties-' : ''}${field.replace(/_/g, '-')}`} />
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
              {[form.load_no ? `Load No ${form.load_no}` : (paper.typed ? 'No Load No' : 'Load No not read'), plural(cases, 'case'), pagesText(paper.pages || [])].join(' · ')}
            </p>
            {!locked && keptUntil && (
              <p className="text-sm text-slate-700" data-testid="review-photo-kept-until">
                {keptUntilText(keptUntil, paper.pageIds?.length || 1)}
              </p>
            )}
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
        {!locked && !view.leftOut && SECOND_WAITS.has(paper.second?.state) && <SecondWaiting second={paper.second} onRetry={onRetry} onGoOn={onGoOn} />}
        {!locked && !view.leftOut && paper.second?.one && <OneReading second={paper.second} onRetry={onRetry} />}
        {!locked && <MarkList marks={marks} onAccept={onAccept} onChoose={onChoose} />}
        {!locked && <ReaderNotes notes={readerNotes(paper)} />}
        {/* Where it stands against the AR (arStanding.js): on the closed face, so a
            difference is seen without opening the card. */}
        {!locked && !view.leftOut && <ArStandingLine ar={view.ar} />}
        {inline.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="review-fix">{inline.map(inlineCell)}</div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="review-siv-toggle">
            {open ? 'Hide the values' : (locked ? 'Show the values' : 'Show and edit every value')}
          </Button>
          {photosRemoved ? (
            <p className="self-center text-base text-slate-700" data-testid="review-siv-photos-removed">
              {removedPhotoText(paper.pageIds.length)}
            </p>
          ) : (
            <Button size="sm" variant="secondary" onClick={onPhotos} data-testid="review-siv-photos">
              <NavIcon name="photo" className="w-5 h-5" /> {plural(paper.pageIds.length, 'photo')}
            </Button>
          )}
          {!locked && actions}
        </div>
      </div>

      {open && (
        <fieldset disabled={locked} className="border-t border-slate-300">
          <PaperSection tone="neutral" className="px-4 py-4 grid grid-cols-2 gap-3" testId="review-section-header">
            <Cell label="Load No" value={form.load_no} onChange={setForm('load_no')} flagged={flagged.has('load_no')} testId="review-load-no" />
            <Cell label="Payment terms (days)" value={form.payment_terms_days} onChange={setForm('payment_terms_days')} flagged={flagged.has('payment_terms_days')} testId="review-terms" />
          </PaperSection>

          <PaperSection tone="goods" title="Items" className={BAND} testId="review-section-items">
            <div className="space-y-4">
              {form.lines.map((l, i) => {
                const f = (name) => flagged.has(`line:${l._key}:${name}`);
                const product = productById.get(String(l.product_id));
                const into = stockedCases(l);
                const w = lineWorkedOut(l, paper.printed?.lines?.[l._key]);
                return (
                  <div key={l._key} className="p-3 rounded-lg border border-slate-300 bg-white" data-testid="review-line">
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
                      <WorkedOut label="Amount" cents={w.amount}
                                 paper={w.amountDiffers ? (w.paperAmountCut ?? peso(w.paperAmount)) : null} testId="review-line-amount" />
                      <WorkedOut label="Discount amount" cents={w.discAmount === null ? null : -w.discAmount}
                                 paper={w.discAmountDiffers ? (w.paperDiscAmountCut ? `−${w.paperDiscAmountCut.replace(/^−/, '')}` : peso(-w.paperDiscAmount)) : null}
                                 testId="review-line-disc-amount" />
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
          </PaperSection>

          <PaperSection tone="goods" title="Empties" className={BAND} testId="review-section-empties">
            <EmptiesBlock form={form} onForm={onForm} deposits={deposits} locked={locked} flagged={flagged}
                          printed={paper.printed || {}} prefix="review" />
          </PaperSection>

          <PaperSection tone="summary" title="Transaction summary" className={BAND} testId="review-section-summary">
            <SummaryBlock form={form} totals={totals} onField={setForm} printed={paper.printed || {}} flagged={flagged} prefix="review" />
          </PaperSection>
        </fieldset>
      )}

      <PaperSection tone="returns" title="Returns — what went back on the truck" className={BAND} testId="review-returns">
        {suggestion && (
          <div className="mb-5">
            <SuggestedReturns suggestion={suggestion} form={form} sizes={sizes}
                              onAnswer={(rowId, value) => onPaper((p) => answerSuggestedRow(p, rowId, value))}
                              onUse={() => onPaper((p) => takeSuggestedReturns(p, suggestion))} />
          </div>
        )}
        <ReturnsSection form={form} locked={locked} sizes={sizes} onSizes={onSizes} errors={returnsErrors} onForm={onForm} />
      </PaperSection>
      <PaperSection tone="neutral" title="What the AR should ask" className={BAND} testId="review-amount">
        <AmountToPay result={amount} truckDay={truckDay || form.received_at} terms={form.payment_terms_days} />
      </PaperSection>
    </article>
  );
}

export { centsOf };
