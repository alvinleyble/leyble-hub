import React, { useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import Spinner from '../../components/ui/Spinner';
import { getCachedProducts } from '../../offline/catalogue.js';
import { WEBSITE } from '../../config/website';
import { changeTruckloadDay, logSivIntoTruckload } from '../../offline/truckloads.js';
import { loadArticleMatches, loadArticleSuggestions, matchFor } from '../../offline/articleMatches.js';
import { articleKey, paperNumberKey, toCentavos } from '../../utils/sivTotals.js';
import { formatPeso } from '../../utils/money';
import { loadEmptySizes } from '../../offline/emptySizes.js';
import { loadEmptiesDeposits } from '../../offline/emptiesDeposits.js';
import ArticleMatchModal from './ArticleMatchModal';
import ReturnsSection from './ReturnsSection';
import { EmptiesBlock, PaperSection, SummaryBlock } from './PaperSections.jsx';
import AmountToPay from './AmountToPay';
import PriceMark from '../../components/priceHistory/PriceMark.jsx';
import useMarkHistory from '../../components/priceHistory/useMarkHistory.js';
import { lineMark } from '../../utils/priceHistory.js';
import { TruckloadDayDialog, fmtDay } from './TruckloadDialogs.jsx';
import { joinedTruckload, loadNoOf, placeSiv, truckloadForLoadNo } from './truckloadTarget.js';
import {
  applyEmptiesDeposits, deliveryToSiv, emptyLine, filledLines, formAmount, formToPayload, formTotals, lineWorkedOut,
  removeLine as removeFormLine, stockedCases, sivToFormState, unmatchedLines, validateSivForm, withFullRows,
} from './sivForm.js';
import { countsStock } from '../../utils/stockStart.js';

const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const INPUT_ERR = 'border-red-500';
// Each section of the paper, in the paper's order (PaperSections.jsx, design standard Q17).
const BAND = 'px-4 sm:px-6 py-5 border-b border-slate-400';

const peso = (cents) => formatPeso(cents / 100);
// The day as a date input holds it; a stored TIMESTAMPTZ read in the tablet's own zone.
const dayOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : new Date(v).toLocaleDateString('en-CA'));

/**
 * After a correction changed an SIV's Load No: move it to the truckload with that
 * number, or to a new one when its truckload still holds other SIVs. Alone on its
 * truckload with no other truckload holding the number, it stays, and the truckload
 * carries the new number. A truckload a move leaves with no live SIV is not shown on
 * the list (IncomingPage shownOnList); a load manifest stored by an older build does
 * not keep it there. A move changes stock only when the truckload it joins came on the
 * other side of 12am Dec 7, 2026 (ADR 0028). Returns the truckload id it ended on, or
 * null when it stayed.
 */
export async function followLoadNo({ delivery, loadNo, truckloads = [], current = null, post }) {
  const from = { id: delivery.truckload_id };
  const dest = truckloadForLoadNo(truckloads, loadNo, { except: from });
  const others = (current?.sivs || []).filter((d) => String(d.id) !== String(delivery.id) && !d.voided_at).length;
  let body = null;
  if (dest && !dest._local && dest.id && !String(dest.id).startsWith('local-')) body = { truckload_id: Number(dest.id) };
  else if (others > 0) body = { new_truckload: true };
  if (!body) return null;
  try {
    const res = await post(`/incoming/${delivery.id}/move`, body);
    return res?.to_truckload_id ?? null;
  } catch (err) {
    if (/already on that truckload/i.test(err?.message || '')) return null;
    throw err;
  }
}
const centsOf = (v) => { try { return toCentavos(v) ?? 0; } catch { return 0; } };

// Apply remembered matches to the lines: a line takes the product its article number is
// matched to, unless the operator answered or changed it on this SIV. Also used by the
// photo review screen (photo/PhotoReview.jsx), which holds several SIVs' lines at once.
export function applyMatches(lines, matches) {
  return lines.map((l) => {
    const key = articleKey(l.article_no);
    if (!key) return l;
    if (l.match_source && l._matchKey === key) return l;
    const m = matchFor(matches, l.article_no);
    if (m) return { ...l, product_id: String(m.product_id), match_source: '', _matchKey: key };
    // A typed article number that changed away from the one answered for: ask again.
    if (l._matchKey && l._matchKey !== key) return { ...l, product_id: '', match_source: '', _matchKey: undefined };
    return l;
  });
}

/**
 * Enter one SIV, or correct one already entered.
 *
 * @param {object}  [delivery]  a saved entry to correct (GET /incoming/:id)
 * @param {object}  [prefill]   a plain SIV object to start from — see sivForm.js; the one
 *                              place a later photo reading fills this form
 * @param {(key:string)=>object|null} [findDuplicate]  live SIV already holding a Delivery No
 * @param {object[]} [truckloads] the Incoming list: a new SIV goes to the live truckload
 *                              with its Load No, else starts one (truckloadTarget.js)
 * @param {object}  [truckload] the truckload it was opened from (or, correcting, the one
 *                              it is on, with its `sivs` and `manifest`). A new SIV starts
 *                              with its Load No, and one with no Load No stays on it.
 */
export default function DeliveryFormModal({
  onClose, onSaved, delivery = null, prefill = null, findDuplicate, truckload = null, truckloads = [],
  website = WEBSITE,
}) {
  const { addToast } = useToast();
  const isEdit = !!delivery;
  // An entry made before SIV entry has no Delivery No and can be corrected without one.
  const deliveryNoRequired = !isEdit || Boolean(delivery.delivery_no);

  const [products, setProducts] = useState([]);
  // The website only (ADR 0027): the one line the product list's read, or the
  // remembered matches', left when it failed, shown above the items. The website keeps
  // no copy to show instead.
  const [productsError, setProductsError] = useState('');
  const [matches, setMatches]   = useState(new Map());
  // The owner's suggested pairs (migration 069): offered first in the question, never applied.
  const [suggestions, setSuggestions] = useState(new Map());
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const truckDay = truckload?.received_at ? dayOf(truckload.received_at) : null;
  const [form, setForm]         = useState(() => {
    const state = sivToFormState(isEdit ? deliveryToSiv(delivery) : (prefill || {}));
    if (!isEdit && truckload && !String(state.load_no).trim()) state.load_no = String(loadNoOf(truckload) || '');
    return isEdit && truckDay ? { ...state, received_at: truckDay } : state;
  });
  // The day the truck came: the truckload's own when the SIV joins one, else today. It
  // shows as a value; "Change day" changes it for the whole truckload.
  const [dayChanged, setDayChanged] = useState(null);
  const [askDay, setAskDay]         = useState(false);
  const [errors, setErrors]     = useState({});
  const [question, setQuestion] = useState(null); // { mode: 'confirm'|'change', questions }
  // The remembered sizes of empties that go back (migration 055).
  const [sizes, setSizes]       = useState(new Map());
  // The remembered deposit of each code in the printed EMPTIES block (migration 066).
  const [deposits, setDeposits] = useState(new Map());
  // Up or down since last time, beside each item. Read in the background; never waited on.
  const markHistory = useMarkHistory();

  // ADR 0015 §8 — the product picker falls back to the catalogue this device already
  // holds, and the matches to the copy it read last, so a truck can be entered blind.
  useEffect(() => {
    loadArticleSuggestions({ website }).then(setSuggestions).catch(() => {});
    Promise.all([
      api.get('/products')
        .then((prods) => prods.filter((p) => p.is_active))
        .catch(async (err) => {
          if (website) {
            setProductsError(err?.message || 'Failed to load products.');
            return [];
          }
          const cached = await getCachedProducts();
          if (cached.length === 0) {
            addToast('Offline and this device has no product list yet — connect once to set it up.', 'error');
          }
          return cached;
        }),
      // On the website a failed read of the matches says its line too (ADR 0027).
      loadArticleMatches({ website }).catch((err) => {
        setProductsError((shown) => shown || err?.message || 'Failed to load the article matches.');
        return new Map();
      }),
      loadEmptySizes(),
      loadEmptiesDeposits(),
    ])
      .then(([prods, held, heldSizes, heldDeposits]) => {
        setProducts(prods);
        setMatches(held);
        setSizes(heldSizes);
        setDeposits(heldDeposits);
        setForm((f) => ({ ...f, lines: applyMatches(f.lines, held), empties: applyEmptiesDeposits(f.empties, heldDeposits) }));
      })
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line

  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const joins = isEdit ? null : joinedTruckload(truckloads, form.load_no, { openedFrom: truckload });
  const ownDay = isEdit ? (truckDay || dayOf(form.received_at)) : (joins?.received_at ? dayOf(joins.received_at) : form.received_at);
  const day = dayChanged || ownDay;
  const totals = formTotals(form);
  const amount = formAmount(form, day);
  const lineErrors = errors.lineErrors || {};

  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const updateLine = (key, field, value) => setForm((f) => {
    const lines = f.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l));
    return { ...f, lines: field === 'article_no' ? applyMatches(lines, matches) : lines };
  });
  const addLine = () => setForm((f) => ({ ...f, lines: [...f.lines, emptyLine()] }));
  const removeLine = (key) => setForm((f) => removeFormLine(f, key));

  // Answers from the match question go onto every line with that article number.
  const applyAnswers = (answers, source) => {
    const next = {
      ...form,
      lines: form.lines.map((l) => {
        const key = articleKey(l.article_no) || l._key;
        return answers[key]
          ? { ...l, product_id: String(answers[key]), match_source: source, _matchKey: articleKey(l.article_no) }
          : l;
      }),
    };
    setForm(next);
    return next;
  };

  const askChange = (line) => {
    const key = articleKey(line.article_no) || line._key;
    setQuestion({
      mode: 'change',
      questions: [{ key, article_no: line.article_no || '—', description: line.description, product_id: line.product_id }],
    });
  };

  const save = async (state) => {
    setSaving(true);
    const payload = formToPayload({ ...state, received_at: day });
    try {
      if (isEdit) {
        // Correcting an SIV already entered re-reconciles stock on a record every device
        // shares, so it needs a connection (ADR 0015 §8), exactly as editing did before.
        await api.patch(`/incoming/${delivery.id}`, payload);
        let movedTo = null;
        if (paperNumberKey(delivery.load_no) !== paperNumberKey(payload.load_no)) {
          movedTo = await followLoadNo({
            delivery, loadNo: payload.load_no, truckloads, current: truckload, post: (u, b) => api.post(u, b),
          });
        }
        if (dayChanged && dayChanged !== ownDay) {
          await changeTruckloadDay({ id: movedTo || delivery.truckload_id }, dayChanged, { patch: (u, b) => api.patch(u, b) });
        }
        const name = payload.delivery_no ? `SIV ${payload.delivery_no}` : 'Entry';
        addToast(movedTo
          ? `${name} corrected and moved to the truckload of Load No ${payload.load_no || '—'}.`
          : countsStock(ownDay) || countsStock(day) ? `${name} corrected; stock updated.` : `${name} corrected. Stock not changed.`, 'success');
        onSaved({ movedTo });
        return;
      }
      // One code path online and blind: issue this device's delivery reference, queue
      // it, drain. Connected, that lands in about a second.
      const profileKey = await api.getActiveProfile();
      const target = placeSiv(truckloads, payload.load_no, { openedFrom: truckload, day });
      if (!target._new && dayChanged && dayChanged !== ownDay) {
        await changeTruckloadDay(target, dayChanged, { patch: (u, b) => api.patch(u, b) }).catch(() => {
          addToast('The day the truck came did not change: that needs a connection.', 'error');
        });
      }
      const result = await logSivIntoTruckload(payload, { ...target, ...(target._local ? { received_at: day } : {}) }, { profileKey });
      const { synced, deliveryRef, refused } = result;
      if (refused) {
        setErrors({ form: refused, ...(/Delivery No/.test(refused) ? { delivery_no: refused } : {}) });
        addToast(refused, 'error');
        return;
      }
      addToast(
        synced
          ? `SIV ${payload.delivery_no} confirmed. ${countsStock(day) ? 'Stock is up.' : 'Stock not changed.'}`
          : `SIV ${payload.delivery_no} saved on this device (${deliveryRef}) · will sync when connected.`,
        'success'
      );
      onSaved({ ...result, target });
    } catch (err) {
      if (err?.data?.code === 'duplicate_delivery_no') setErrors({ delivery_no: err.message });
      addToast(err.message || `Failed to ${isEdit ? 'correct' : 'confirm'} the SIV.`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirm = () => {
    const errs = validateSivForm(form, { deliveryNoRequired, findDuplicate });
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const unmatched = unmatchedLines(form);
    if (unmatched.length) {
      const seen = new Map();
      for (const l of unmatched) {
        const key = articleKey(l.article_no) || l._key;
        if (!seen.has(key)) seen.set(key, { key, article_no: l.article_no, description: l.description });
      }
      setQuestion({ mode: 'confirm', questions: [...seen.values()] });
      return;
    }
    save(form);
  };

  const onAnswer = (answers) => {
    const mode = question.mode;
    setQuestion(null);
    const next = applyAnswers(answers, mode === 'change' ? 'changed' : 'asked');
    if (mode === 'confirm') save(next);
  };

  const title = isEdit ? (delivery.delivery_no ? `Correct SIV ${delivery.delivery_no}` : 'Correct entry') : 'Enter SIV';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50"
      role="dialog" aria-modal="true" aria-labelledby="delivery-modal-title"
      onClick={(e) => { if (e.target === e.currentTarget && !question) onClose(); }}
      data-testid="siv-form"
    >
      <div className="bg-white w-full sm:rounded-xl sm:max-w-3xl h-[95vh] sm:h-auto sm:max-h-[95vh] flex flex-col shadow-2xl">

        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-slate-400 shrink-0">
          <h2 id="delivery-modal-title" className="text-xl font-bold text-slate-900">{title}</h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-12 h-12 flex items-center justify-center rounded-lg text-slate-500
                       hover:text-slate-700 hover:bg-slate-100
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center py-20"><Spinner size="lg" /></div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto">
              {/* ── Top of the paper ─────────────────────────────────── */}
              <PaperSection tone="neutral" className={`${BAND} space-y-4`} testId="siv-section-header">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <FormField label="Delivery No" required={deliveryNoRequired} error={errors.delivery_no}>
                    <input type="text" inputMode="numeric" value={form.delivery_no} onChange={setField('delivery_no')}
                           className={`${INPUT} ${errors.delivery_no ? INPUT_ERR : ''}`} autoFocus={!isEdit}
                           data-testid="siv-delivery-no" />
                  </FormField>
                  <FormField label="Load No">
                    <input type="text" inputMode="numeric" value={form.load_no} onChange={setField('load_no')} className={INPUT}
                           data-testid="siv-load-no" />
                  </FormField>
                  <FormField label="Payment terms (days)" error={errors.payment_terms_days}>
                    <input type="number" min="1" step="1" inputMode="numeric" value={form.payment_terms_days}
                           onChange={setField('payment_terms_days')} className={INPUT} data-testid="siv-terms" />
                  </FormField>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3" data-testid="siv-truck-day">
                  <div>
                    <p className="text-sm font-semibold text-slate-700">Day the truck came</p>
                    <p className="text-lg font-semibold text-slate-900" data-testid="siv-received-at">{fmtDay(day)}</p>
                    {errors.received_at && <p role="alert" className="text-sm text-red-600 font-medium">{errors.received_at}</p>}
                  </div>
                  <Button variant="secondary" onClick={() => setAskDay(true)} data-testid="siv-change-day">Change day</Button>
                </div>
              </PaperSection>

              {/* ── Items ────────────────────────────────────────────── */}
              <PaperSection
                tone="goods" title="Items" className={BAND} testId="siv-section-items"
                right={(
                  <p className="text-sm text-slate-700">
                    {filledLines(form).length} item{filledLines(form).length === 1 ? '' : 's'}
                  </p>
                )}
              >
                {productsError && (
                  <p role="alert" data-testid="siv-products-error" className="text-base text-slate-700 mb-3">{productsError}</p>
                )}
                {errors.lines && <p role="alert" className="text-sm text-red-600 font-medium mb-3">{errors.lines}</p>}

                <div className="space-y-4">
                  {withFullRows(form).lines.map((line, i) => (
                    <SivLine
                      key={line._key}
                      index={i}
                      line={line}
                      errors={lineErrors[line._key] || {}}
                      product={productById.get(String(line.product_id))}
                      matched={Boolean(matchFor(matches, line.article_no))}
                      onChange={(field, value) => updateLine(line._key, field, value)}
                      onRemove={() => removeLine(line._key)}
                      onChangeMatch={() => askChange(line)}
                      priceMark={lineMark(markHistory?.history, line, day, markHistory?.unknownKeys)}
                    />
                  ))}
                </div>
                <Button variant="secondary" className="mt-4 w-full sm:w-auto" onClick={addLine} data-testid="siv-add-line">
                  + Add item
                </Button>
              </PaperSection>

              {/* ── Empties: the supplier's printed EMPTIES block ────── */}
              <PaperSection tone="goods" title="Empties" className={BAND} testId="siv-section-empties">
                <EmptiesBlock form={form} onForm={setForm} deposits={deposits} errors={errors.emptiesErrors || {}} prefix="siv" />
              </PaperSection>

              {/* ── Transaction summary ─────────────────────────────── */}
              <PaperSection tone="summary" title="Transaction summary" className={BAND} testId="siv-section-summary">
                <SummaryBlock form={form} totals={totals} errors={errors} prefix="siv"
                              onField={(field) => (value) => setForm((f) => ({ ...f, [field]: value }))} />
              </PaperSection>

              {/* ── Returns: what went back on the truck ─────────────── */}
              <PaperSection tone="returns" title="Returns — what went back on the truck" className={BAND} testId="siv-section-returns">
                <ReturnsSection form={form} onForm={setForm} sizes={sizes} onSizes={setSizes} errors={errors} />
              </PaperSection>

              {/* ── What the AR should ask ────────────────────────── */}
              <PaperSection tone="neutral" title="What the AR should ask" className="px-4 sm:px-6 py-5" testId="siv-form-amount">
                <AmountToPay result={amount} truckDay={day} terms={form.payment_terms_days} />
              </PaperSection>
            </div>

            <div className="flex gap-3 justify-end px-4 sm:px-6 py-4 border-t border-slate-400 shrink-0 bg-white">
              {errors.form && <p role="alert" className="mr-auto self-center text-sm text-red-600 font-medium">{errors.form}</p>}
              <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button onClick={handleConfirm} loading={saving} data-testid="siv-confirm">
                {isEdit ? 'Save correction' : 'Confirm SIV'}
              </Button>
            </div>
          </>
        )}
      </div>

      {askDay && (
        <TruckloadDayDialog
          title="Day the truck came" initial={day} confirmLabel="Use this day"
          onClose={() => setAskDay(false)}
          onSave={(d) => { setDayChanged(d); setAskDay(false); }}
        />
      )}

      {question && (
        <ArticleMatchModal
          questions={question.questions}
          products={products}
          suggestions={suggestions}
          listError={productsError}
          title={question.mode === 'change' ? 'Change which product this is' : undefined}
          confirmLabel={question.mode === 'change' ? 'Use this product' : undefined}
          onAnswer={onAnswer}
          onClose={() => setQuestion(null)}
        />
      )}
    </div>
  );
}

function SivLine({ index, line, errors, product, matched, onChange, onRemove, onChangeMatch, priceMark = null }) {
  // The printed description is kept and shown beside the article number, never typed.
  const set = (field) => (e) => onChange(field, e.target.value);
  const cases = Number(line.cases);
  const validCases = Number.isInteger(cases) && cases > 0;
  const priceTyped = String(line.unit_price).trim() !== '';
  const free = priceTyped && centsOf(line.unit_price) === 0;
  // The yardstick's own figures (sivForm.js lineWorkedOut), never a second formula.
  const worked = lineWorkedOut(line);
  const amount = worked.amount ?? 0;
  const discount = worked.discAmount ?? 0;
  const into = stockedCases(line);
  const label = `item ${index + 1}`;

  return (
    <div className="p-3 sm:p-4 rounded-lg border border-slate-300 bg-white" data-testid="siv-line">
      <div className="flex items-start gap-2">
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1 flex-1 min-w-0">
          <FormField label="Article No" error={errors.article_no} className="w-full sm:w-40">
            <input type="text" inputMode="numeric" value={line.article_no} onChange={set('article_no')}
                   className={`${INPUT} ${errors.article_no ? INPUT_ERR : ''}`} aria-label={`Article No, ${label}`}
                   data-testid="siv-article-no" />
          </FormField>
          {String(line.description || '').trim() && (
            <p className="text-base text-slate-800 pb-3 min-w-0 break-words" data-testid="siv-description">{line.description}</p>
          )}
        </div>
        <button
          type="button" onClick={onRemove} aria-label={`Remove ${label}`}
          className="mt-7 w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500
                     hover:text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      {/* Which of our products this goes into */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[48px]" data-testid="siv-line-product">
        {product ? (
          <>
            <p className="text-base text-slate-800 min-w-0 break-words">
              Our product: <span className="font-semibold">{product.sku ? `${product.sku} · ` : ''}{product.name}</span>
              {line.match_source === 'asked' && <span className="text-sm text-slate-600"> (new match)</span>}
              {line.match_source === 'changed' && <span className="text-sm text-slate-600"> (changed)</span>}
              {!line.match_source && matched && <span className="text-sm text-slate-600"> (remembered)</span>}
            </p>
            {line.article_no.trim() && (
              <Button variant="ghost" size="sm" onClick={onChangeMatch} className="text-blue-800 underline">
                Change
              </Button>
            )}
          </>
        ) : line.article_no.trim() ? (
          <p className="text-base text-amber-800">New article</p>
        ) : null}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-1">
        <FormField label="Cases" required error={errors.cases}>
          <input type="number" min="1" step="1" inputMode="numeric" value={line.cases} onChange={set('cases')}
                 className={`${INPUT} ${errors.cases ? INPUT_ERR : ''}`} aria-label={`Cases, ${label}`}
                 data-testid="siv-cases" />
        </FormField>
        <FormField label="Price / case (₱)" required error={errors.unit_price}>
          <input type="text" inputMode="decimal" value={line.unit_price} onChange={set('unit_price')}
                 className={`${INPUT} text-right tabular-nums ${errors.unit_price ? INPUT_ERR : ''}`}
                 aria-label={`Unit price per case, ${label}`} data-testid="siv-unit-price" />
        </FormField>
        <FormField label="Cash discount / case (₱)" error={errors.discount_per_case} className="col-span-2 sm:col-span-1">
          <div className="flex items-center gap-1">
            <span className="text-lg font-semibold text-slate-700" aria-hidden="true">−</span>
            <input type="text" inputMode="decimal" value={line.discount_per_case}
                   onChange={(e) => onChange('discount_per_case', e.target.value.replace(/^[-−]\s*/, ''))}
                   placeholder="0.00"
                   className={`${INPUT} text-right tabular-nums ${errors.discount_per_case ? INPUT_ERR : ''}`}
                   aria-label={`Cash discount per case, ${label}`} data-testid="siv-discount" />
          </div>
        </FormField>
      </div>

      {priceMark && <div className="mt-3"><PriceMark change={priceMark} testId="siv-price-mark" /></div>}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-base">
        <div className="flex flex-wrap items-center gap-2">
          {free && (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-semibold border bg-emerald-50 text-emerald-800 border-emerald-300">
              Free goods
            </span>
          )}
          {validCases && (
            <span className="text-slate-700">
              Into stock: <span className="font-semibold tabular-nums">{into}</span> case{into === 1 ? '' : 's'}
            </span>
          )}
        </div>
        {validCases && priceTyped && (
          <span className="text-slate-800 tabular-nums whitespace-nowrap">
            {peso(amount)}{discount ? <span className="text-slate-600"> · {peso(-discount)}</span> : null}
          </span>
        )}
      </div>
    </div>
  );
}
