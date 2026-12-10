import React, { useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import Spinner from '../../components/ui/Spinner';
import { getCachedProducts } from '../../offline/catalogue.js';
import { logSivIntoTruckload } from '../../offline/truckloads.js';
import { loadArticleMatches, matchFor } from '../../offline/articleMatches.js';
import { paperNumberKey, toCentavos } from '../../utils/sivTotals.js';
import { formatPeso } from '../../utils/money';
import { loadEmptySizes } from '../../offline/emptySizes.js';
import ArticleMatchModal from './ArticleMatchModal';
import SivTotals from './SivTotals';
import ReturnsSection from './ReturnsSection';
import AmountToPay from './AmountToPay';
import PriceMark from '../../components/priceHistory/PriceMark.jsx';
import useMarkHistory from '../../components/priceHistory/useMarkHistory.js';
import { lineMark } from '../../utils/priceHistory.js';
import {
  CANCEL_REASONS, deliveryToSiv, emptyEmptiesLine, emptyLine, filledLines, formAmount, formToPayload,
  formTotals, stockedCases, sivToFormState, unmatchedLines, validateSivForm,
} from './sivForm.js';

const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const INPUT_ERR = 'border-red-500';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';

const peso = (cents) => formatPeso(cents / 100);
// The day as a date input holds it; a stored TIMESTAMPTZ read in the tablet's own zone.
const dayOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : new Date(v).toLocaleDateString('en-CA'));
const centsOf = (v) => { try { return toCentavos(v) ?? 0; } catch { return 0; } };

// Apply remembered matches to the lines: a line takes the product its article number is
// matched to, unless the operator answered or changed it on this SIV. Also used by the
// photo review screen (photo/PhotoReview.jsx), which holds several SIVs' lines at once.
export function applyMatches(lines, matches) {
  return lines.map((l) => {
    const key = paperNumberKey(l.article_no);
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
 * @param {object}  [truckload] the truckload this SIV is entered into (migration 054). The
 *                              day the truck came is the truckload's: the field shows it
 *                              and is changed on the truckload, not here.
 */
export default function DeliveryFormModal({
  onClose, onSaved, delivery = null, prefill = null, findDuplicate, truckload = null,
}) {
  const { addToast } = useToast();
  const isEdit = !!delivery;
  // An entry made before SIV entry has no Delivery No and can be corrected without one.
  const deliveryNoRequired = !isEdit || Boolean(delivery.delivery_no);

  const [products, setProducts] = useState([]);
  const [matches, setMatches]   = useState(new Map());
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const truckDay = truckload?.received_at ? dayOf(truckload.received_at) : null;
  const [form, setForm]         = useState(() => {
    const state = sivToFormState(isEdit ? deliveryToSiv(delivery) : (prefill || {}));
    return truckDay ? { ...state, received_at: truckDay } : state;
  });
  const [errors, setErrors]     = useState({});
  const [question, setQuestion] = useState(null); // { mode: 'confirm'|'change', questions }
  // The remembered sizes of empties that go back (migration 055).
  const [sizes, setSizes]       = useState(new Map());
  // Up or down since last time, beside each item. Read in the background; never waited on.
  const markHistory = useMarkHistory();

  // ADR 0015 §8 — the product picker falls back to the catalogue this device already
  // holds, and the matches to the copy it read last, so a truck can be entered blind.
  useEffect(() => {
    Promise.all([
      api.get('/products')
        .then((prods) => prods.filter((p) => p.is_active))
        .catch(async () => {
          const cached = await getCachedProducts();
          if (cached.length === 0) {
            addToast('Offline and this device has no product list yet — connect once to set it up.', 'error');
          }
          return cached;
        }),
      loadArticleMatches(),
      loadEmptySizes(),
    ])
      .then(([prods, held, heldSizes]) => {
        setProducts(prods);
        setMatches(held);
        setSizes(heldSizes);
        setForm((f) => ({ ...f, lines: applyMatches(f.lines, held) }));
      })
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line

  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const totals = formTotals(form);
  const amount = formAmount(form, truckDay || form.received_at);
  const lineErrors = errors.lineErrors || {};

  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const updateLine = (key, field, value) => setForm((f) => {
    const lines = f.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l));
    return { ...f, lines: field === 'article_no' ? applyMatches(lines, matches) : lines };
  });
  const addLine = () => setForm((f) => ({ ...f, lines: [...f.lines, emptyLine()] }));
  const removeLine = (key) => setForm((f) => {
    const lines = f.lines.filter((l) => l._key !== key);
    return { ...f, lines: lines.length ? lines : [emptyLine()] };
  });

  const updateEmpties = (key, field, value) => setForm((f) => ({
    ...f,
    empties: f.empties.map((e) => (e._key === key ? { ...e, [field]: value } : e)),
  }));
  const addEmpties = () => setForm((f) => ({ ...f, empties: [...f.empties, emptyEmptiesLine()] }));
  const removeEmpties = (key) => setForm((f) => ({ ...f, empties: f.empties.filter((e) => e._key !== key) }));

  // Answers from the match question go onto every line with that article number.
  const applyAnswers = (answers, source) => {
    const next = {
      ...form,
      lines: form.lines.map((l) => {
        const key = paperNumberKey(l.article_no) || l._key;
        return answers[key]
          ? { ...l, product_id: String(answers[key]), match_source: source, _matchKey: paperNumberKey(l.article_no) }
          : l;
      }),
    };
    setForm(next);
    return next;
  };

  const askChange = (line) => {
    const key = paperNumberKey(line.article_no) || line._key;
    setQuestion({
      mode: 'change',
      questions: [{ key, article_no: line.article_no || '—', description: line.description, product_id: line.product_id }],
    });
  };

  const save = async (state) => {
    setSaving(true);
    const payload = formToPayload(state);
    try {
      if (isEdit) {
        // Correcting an SIV already entered re-reconciles stock on a record every device
        // shares, so it needs a connection (ADR 0015 §8), exactly as editing did before.
        await api.patch(`/incoming/${delivery.id}`, payload);
        addToast(`${payload.delivery_no ? `SIV ${payload.delivery_no}` : 'Entry'} corrected; stock updated.`, 'success');
      } else {
        // One code path online and blind: issue this device's delivery reference,
        // queue it, drain. Connected, that lands in about a second.
        const profileKey = await api.getActiveProfile();
        const result = await logSivIntoTruckload(payload, truckload, { profileKey });
        const { synced, deliveryRef, refused } = result;
        if (refused) {
          setErrors({ form: refused, ...(/Delivery No/.test(refused) ? { delivery_no: refused } : {}) });
          addToast(refused, 'error');
          return;
        }
        addToast(
          synced
            ? `SIV ${payload.delivery_no} confirmed. Stock is up.`
            : `SIV ${payload.delivery_no} saved on this device (${deliveryRef}) · will sync when connected.`,
          'success'
        );
        onSaved(result);
        return;
      }
      onSaved();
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
        const key = paperNumberKey(l.article_no) || l._key;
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
              <section className="px-4 sm:px-6 py-5 border-b border-slate-400 space-y-4">
                <p className={SECTION_TITLE}>From the top of the SIV</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FormField label="Delivery No" required={deliveryNoRequired} error={errors.delivery_no}>
                    <input type="text" inputMode="numeric" value={form.delivery_no} onChange={setField('delivery_no')}
                           className={`${INPUT} ${errors.delivery_no ? INPUT_ERR : ''}`} autoFocus={!isEdit}
                           data-testid="siv-delivery-no" />
                  </FormField>
                  <FormField label="Ord.No" hint="Optional">
                    <input type="text" inputMode="numeric" value={form.order_no} onChange={setField('order_no')} className={INPUT} />
                  </FormField>
                  <FormField label="Load No" hint="SIVs with the same Load No came on one truck">
                    <input type="text" inputMode="numeric" value={form.load_no} onChange={setField('load_no')} className={INPUT}
                           data-testid="siv-load-no" />
                  </FormField>
                  <FormField label="Payment terms (days)" hint={'"7 day from billing day" → 7'} error={errors.payment_terms_days}>
                    <input type="number" min="1" step="1" inputMode="numeric" value={form.payment_terms_days}
                           onChange={setField('payment_terms_days')} className={INPUT} />
                  </FormField>
                  <FormField label="Date on the paper" hint="As printed">
                    <input type="date" value={form.invoice_date} onChange={setField('invoice_date')} className={INPUT} />
                  </FormField>
                  <FormField label="Day the truck came" required error={errors.received_at}
                             hint={truckDay ? 'Same for every SIV on this truckload. Change it on the truckload.' : undefined}>
                    <input type="date" value={form.received_at} onChange={setField('received_at')}
                           className={`${INPUT} ${truckDay ? 'bg-slate-100 text-slate-700' : ''}`}
                           disabled={Boolean(truckDay)} data-testid="siv-received-at" />
                  </FormField>
                  <FormField label="Supplier" required error={errors.supplier_name}>
                    <input type="text" value={form.supplier_name} onChange={setField('supplier_name')} className={INPUT} />
                  </FormField>
                  <FormField label="Notes" hint="Optional">
                    <input type="text" value={form.notes} onChange={setField('notes')} className={INPUT} />
                  </FormField>
                </div>
              </section>

              {/* ── Items ────────────────────────────────────────────── */}
              <section className="px-4 sm:px-6 py-5 border-b border-slate-400">
                <div className="flex items-center justify-between mb-3">
                  <p className={SECTION_TITLE}>Items</p>
                  <p className="text-sm text-slate-600">
                    {filledLines(form).length} item{filledLines(form).length === 1 ? '' : 's'}
                  </p>
                </div>
                {errors.lines && <p role="alert" className="text-sm text-red-600 font-medium mb-3">{errors.lines}</p>}

                <div className="space-y-4">
                  {form.lines.map((line, i) => (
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
                      priceMark={lineMark(markHistory?.history, line, form.received_at, markHistory?.unknownKeys)}
                    />
                  ))}
                </div>
                <Button variant="secondary" className="mt-4 w-full sm:w-auto" onClick={addLine} data-testid="siv-add-line">
                  + Add item
                </Button>
              </section>

              {/* ── Empties ─────────────────────────────────────────── */}
              <section className="px-4 sm:px-6 py-5 border-b border-slate-400">
                <p className={SECTION_TITLE}>Empties</p>
                <p className="text-sm text-slate-600 mt-1 mb-3">
                  Optional — the EMPTIES block, as printed. Saved for the record; it does not change stock.
                </p>
                <div className="space-y-3">
                  {form.empties.map((e) => (
                    <EmptiesLine key={e._key} line={e}
                                 onChange={(field, value) => updateEmpties(e._key, field, value)}
                                 onRemove={() => removeEmpties(e._key)} />
                  ))}
                </div>
                <Button variant="secondary" className="mt-3 w-full sm:w-auto" onClick={addEmpties}>
                  + Add empties line
                </Button>
              </section>

              {/* ── Returns: what went back on the truck ─────────────── */}
              <section className="px-4 sm:px-6 py-5 border-b border-slate-400">
                <p className={SECTION_TITLE}>Returns — what went back on the truck</p>
                <p className="text-sm text-slate-600 mt-1 mb-4">
                  From the RETURNS box, written by hand after unloading. Leave it empty if nothing went back.
                </p>
                <ReturnsSection form={form} onForm={setForm} sizes={sizes} onSizes={setSizes} errors={errors} />
              </section>

              {/* ── Totals ──────────────────────────────────────────── */}
              <section className="px-4 sm:px-6 py-5">
                <p className={`${SECTION_TITLE} mb-3`}>Transaction summary</p>
                <SivTotals
                  totals={totals}
                  containersInput={(
                    <input type="text" inputMode="decimal" value={form.containers_amount}
                           onChange={setField('containers_amount')} placeholder="0.00"
                           className={`${INPUT} text-right tabular-nums ${errors.containers_amount ? INPUT_ERR : ''}`}
                           aria-label="Containers" />
                  )}
                  printedInput={(
                    <input type="text" inputMode="decimal" value={form.printed_total}
                           onChange={setField('printed_total')}
                           className={`${INPUT} text-right tabular-nums ${errors.printed_total ? INPUT_ERR : ''}`}
                           aria-label="Total as printed" data-testid="siv-printed-total" />
                  )}
                  errors={errors}
                />
              </section>

              {/* ── What PartnerKonnect should ask ──────────────────── */}
              <section className="px-4 sm:px-6 py-5 border-t border-slate-400" data-testid="siv-form-amount">
                <p className={`${SECTION_TITLE} mb-3`}>What PartnerKonnect should ask</p>
                <AmountToPay result={amount} truckDay={truckDay || form.received_at} terms={form.payment_terms_days} />
              </section>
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

      {question && (
        <ArticleMatchModal
          questions={question.questions}
          products={products}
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
  const set = (field) => (e) => onChange(field, e.target.value);
  const cases = Number(line.cases);
  const validCases = Number.isInteger(cases) && cases > 0;
  const priceTyped = String(line.unit_price).trim() !== '';
  const free = priceTyped && centsOf(line.unit_price) === 0;
  const amount = validCases ? cases * centsOf(line.unit_price) : 0;
  const discount = validCases ? cases * Math.abs(centsOf(line.discount_per_case)) : 0;
  const cancelled = Number(line.cancelled_cases) || 0;
  const into = stockedCases(line);
  const label = `item ${index + 1}`;

  return (
    <div className="p-3 sm:p-4 rounded-lg border border-slate-300 bg-slate-50" data-testid="siv-line">
      <div className="flex items-start gap-2">
        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 flex-1 min-w-0">
          <FormField label="Article No" error={errors.article_no}>
            <input type="text" inputMode="numeric" value={line.article_no} onChange={set('article_no')}
                   className={`${INPUT} ${errors.article_no ? INPUT_ERR : ''}`} aria-label={`Article No, ${label}`}
                   data-testid="siv-article-no" />
          </FormField>
          <FormField label="Description" hint="As printed">
            <input type="text" value={line.description} onChange={set('description')} className={INPUT} />
          </FormField>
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
          <p className="text-base text-amber-800">
            New article — you will be asked which of our products it is when you confirm.
          </p>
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
        <FormField label="BO (cases)" error={errors.bo_cases}>
          <input type="number" min="0" step="1" inputMode="numeric" value={line.bo_cases} onChange={set('bo_cases')}
                 className={`${INPUT} ${errors.bo_cases ? INPUT_ERR : ''}`} aria-label={`BO cases, ${label}`}
                 data-testid="siv-bo" />
        </FormField>
        <FormField label="Cancelled (cases)" error={errors.cancelled_cases}>
          <input type="number" min="0" step="1" inputMode="numeric" value={line.cancelled_cases} onChange={set('cancelled_cases')}
                 className={`${INPUT} ${errors.cancelled_cases ? INPUT_ERR : ''}`} aria-label={`Cancelled cases, ${label}`}
                 data-testid="siv-cancelled" />
        </FormField>
        {cancelled > 0 && (
          <FormField label="Why cancelled" required error={errors.cancel_reason} className="col-span-2 sm:col-span-1">
            <select value={line.cancel_reason} onChange={set('cancel_reason')}
                    className={`${INPUT} ${errors.cancel_reason ? INPUT_ERR : ''}`} aria-label={`Why cancelled, ${label}`}
                    data-testid="siv-cancel-reason">
              <option value="">Choose…</option>
              {CANCEL_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </FormField>
        )}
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

function EmptiesLine({ line, onChange, onRemove }) {
  const set = (field) => (e) => onChange(field, e.target.value);
  const delivered = Number(line.delivered);
  const returned = Number(line.returned) || 0;
  const netHint = String(line.delivered).trim() !== '' && Number.isFinite(delivered) ? String(delivered - returned) : '';
  return (
    <div className="p-3 rounded-lg border border-slate-300 bg-white" data-testid="siv-empties-line">
      <div className="flex items-start gap-2">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 flex-1 min-w-0">
          <FormField label="Code">
            <input type="text" value={line.code} onChange={set('code')} className={INPUT} />
          </FormField>
          <FormField label="Description" className="col-span-1 sm:col-span-3">
            <input type="text" value={line.description} onChange={set('description')} className={INPUT} />
          </FormField>
          <FormField label="Delivered">
            <input type="number" step="1" inputMode="numeric" value={line.delivered} onChange={set('delivered')} className={INPUT} />
          </FormField>
          <FormField label="Returned">
            <input type="number" step="1" inputMode="numeric" value={line.returned} onChange={set('returned')} className={INPUT} />
          </FormField>
          <FormField label="Net">
            <input type="number" step="1" inputMode="numeric" value={line.net} onChange={set('net')}
                   placeholder={netHint} className={INPUT} />
          </FormField>
          <FormField label="Deposit / case (₱)">
            <input type="text" inputMode="decimal" value={line.deposit_per_case} onChange={set('deposit_per_case')}
                   className={`${INPUT} text-right tabular-nums`} />
          </FormField>
          <FormField label="Amount (₱)" className="col-span-2 sm:col-span-1">
            <input type="text" inputMode="decimal" value={line.amount} onChange={set('amount')}
                   className={`${INPUT} text-right tabular-nums`} />
          </FormField>
        </div>
        <button
          type="button" onClick={onRemove} aria-label="Remove empties line"
          className="mt-7 w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500
                     hover:text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>
    </div>
  );
}
