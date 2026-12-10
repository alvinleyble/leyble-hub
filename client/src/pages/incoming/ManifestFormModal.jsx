import React, { useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import { getCachedProducts } from '../../offline/catalogue.js';
import { loadArticleMatches, matchFor } from '../../offline/articleMatches.js';
import { logManifestLocalFirst } from '../../offline/truckloads.js';
import {
  emptyManifestLine, filledManifestLines, manifestFormToPayload, manifestRowsTotal,
  manifestToFormState, validateManifestForm,
} from './manifestForm.js';
import { plural } from './truckloadStatus.js';

const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const INPUT_ERR = 'border-red-500';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';

/**
 * Enter a truckload's load manifest, or correct one already entered.
 *
 * Essential fields only: Shipment Number, the Delivery Date as printed, the product rows
 * (article number, description, cases) and the printed Total For Delivered Products.
 * A manifest never moves stock and never asks which of our products an article is; it
 * only shows the match when one is already remembered.
 *
 * @param {object} [manifest]  a saved manifest to correct (needs a connection)
 * @param {object} [prefill]   a plain manifest object — see manifestForm.js; the one place
 *                             a later photo reading fills this form
 * @param {object} [truckload] the truckload it is entered into (new manifest)
 */
export default function ManifestFormModal({ onClose, onSaved, manifest = null, prefill = null, truckload = null }) {
  const { addToast } = useToast();
  const isEdit = Boolean(manifest);
  const [form, setForm] = useState(() => manifestToFormState(isEdit ? manifest : (prefill || {})));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [matches, setMatches] = useState(new Map());
  const [products, setProducts] = useState([]);

  useEffect(() => {
    loadArticleMatches().then(setMatches).catch(() => {});
    getCachedProducts().then(setProducts).catch(() => {});
  }, []);

  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const total = manifestRowsTotal(form);
  const lineErrors = errors.lineErrors || {};

  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const updateLine = (key, field, value) => setForm((f) => ({
    ...f, lines: f.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l)),
  }));
  const addLine = () => setForm((f) => ({ ...f, lines: [...f.lines, emptyManifestLine()] }));
  const removeLine = (key) => setForm((f) => {
    const lines = f.lines.filter((l) => l._key !== key);
    return { ...f, lines: lines.length ? lines : [emptyManifestLine()] };
  });

  // Which of our products a row is, when a match is already remembered.
  const matchedProduct = (articleNo) => {
    const m = matchFor(matches, articleNo);
    if (!m) return null;
    const p = productById.get(String(m.product_id));
    const name = m.product_name || p?.name;
    if (!name) return null;
    const sku = m.sku || p?.sku;
    return `${sku ? `${sku} · ` : ''}${name}`;
  };

  const save = async () => {
    const errs = validateManifestForm(form);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    const payload = manifestFormToPayload(form);
    try {
      if (isEdit) {
        await api.patch(`/incoming/manifests/${manifest.id}`, payload);
        addToast(`Load manifest ${payload.shipment_no} corrected.`, 'success');
        onSaved();
        return;
      }
      const profileKey = await api.getActiveProfile();
      const result = await logManifestLocalFirst(payload, truckload, { profileKey });
      if (result.refused) {
        setErrors({ form: result.refused });
        addToast(result.refused, 'error');
        return;
      }
      addToast(result.synced
        ? `Load manifest ${payload.shipment_no} added.`
        : `Load manifest ${payload.shipment_no} saved on this device · will sync when connected.`, 'success');
      onSaved(result);
    } catch (err) {
      setErrors({ form: err.message });
      addToast(err.message || 'Failed to save the load manifest.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const rows = filledManifestLines(form).length;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50"
      role="dialog" aria-modal="true" aria-labelledby="manifest-modal-title"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      data-testid="manifest-form"
    >
      <div className="bg-white w-full sm:rounded-xl sm:max-w-2xl h-[95vh] sm:h-auto sm:max-h-[95vh] flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-slate-400 shrink-0">
          <h2 id="manifest-modal-title" className="text-xl font-bold text-slate-900">
            {isEdit ? `Correct load manifest ${manifest.shipment_no}` : 'Add load manifest'}
          </h2>
          <button
            onClick={onClose} aria-label="Close"
            className="w-12 h-12 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                       hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <section className="px-4 sm:px-6 py-5 border-b border-slate-400 space-y-4">
            <p className={SECTION_TITLE}>From the top of the load manifest</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormField label="Shipment Number" required error={errors.shipment_no}
                         hint="The SIVs' Load No, without its leading zeros">
                <input type="text" inputMode="numeric" value={form.shipment_no} onChange={setField('shipment_no')}
                       className={`${INPUT} ${errors.shipment_no ? INPUT_ERR : ''}`} autoFocus={!isEdit}
                       data-testid="manifest-shipment-no" />
              </FormField>
              <FormField label="Delivery Date" hint="As printed">
                <input type="date" value={form.delivery_date} onChange={setField('delivery_date')} className={INPUT}
                       data-testid="manifest-delivery-date" />
              </FormField>
            </div>
          </section>

          <section className="px-4 sm:px-6 py-5 border-b border-slate-400">
            <div className="flex items-center justify-between mb-3">
              <p className={SECTION_TITLE}>Products</p>
              <p className="text-sm text-slate-600">{plural(rows, 'row')}</p>
            </div>
            <p className="text-sm text-slate-600 mb-3">
              The product rows only. Leave out the empties and pallets block and the Sub-Totals.
            </p>
            {errors.lines && <p role="alert" className="text-sm text-red-600 font-medium mb-3">{errors.lines}</p>}
            <div className="space-y-3">
              {form.lines.map((line, i) => {
                const le = lineErrors[line._key] || {};
                const ours = line.article_no.trim() ? matchedProduct(line.article_no) : null;
                return (
                  <div key={line._key} className="p-3 rounded-lg border border-slate-300 bg-slate-50" data-testid="manifest-line">
                    <div className="flex items-start gap-2">
                      <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,6rem)] gap-3 flex-1 min-w-0">
                        <FormField label="Article No" required error={le.article_no}>
                          <input type="text" inputMode="numeric" value={line.article_no}
                                 onChange={(e) => updateLine(line._key, 'article_no', e.target.value)}
                                 className={`${INPUT} ${le.article_no ? INPUT_ERR : ''}`}
                                 aria-label={`Article No, row ${i + 1}`} data-testid="manifest-article-no" />
                        </FormField>
                        <FormField label="Cases" required error={le.cases} className="sm:order-last">
                          <input type="number" min="1" step="1" inputMode="numeric" value={line.cases}
                                 onChange={(e) => updateLine(line._key, 'cases', e.target.value)}
                                 className={`${INPUT} ${le.cases ? INPUT_ERR : ''}`}
                                 aria-label={`Cases, row ${i + 1}`} data-testid="manifest-cases" />
                        </FormField>
                        <FormField label="Description" hint="As printed" className="col-span-2 sm:col-span-1">
                          <input type="text" value={line.description}
                                 onChange={(e) => updateLine(line._key, 'description', e.target.value)}
                                 className={INPUT} aria-label={`Description, row ${i + 1}`} />
                        </FormField>
                      </div>
                      <button
                        type="button" onClick={() => removeLine(line._key)} aria-label={`Remove row ${i + 1}`}
                        className="mt-7 w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500
                                   hover:text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                      >
                        <NavIcon name="close" className="w-6 h-6" />
                      </button>
                    </div>
                    {ours && (
                      <p className="mt-2 text-base text-slate-800 break-words" data-testid="manifest-line-match">
                        Our product: <span className="font-semibold">{ours}</span>
                        <span className="text-sm text-slate-600"> (remembered)</span>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <Button variant="secondary" className="mt-4 w-full sm:w-auto" onClick={addLine} data-testid="manifest-add-line">
              + Add row
            </Button>
          </section>

          <section className="px-4 sm:px-6 py-5">
            <p className={`${SECTION_TITLE} mb-3`}>Total For Delivered Products</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <FormField label="As printed (cases)" hint="Optional" error={errors.printed_total_cases}>
                <input type="number" min="0" step="1" inputMode="numeric" value={form.printed_total_cases}
                       onChange={setField('printed_total_cases')}
                       className={`${INPUT} ${errors.printed_total_cases ? INPUT_ERR : ''}`}
                       data-testid="manifest-printed-total" />
              </FormField>
              <div className="sm:pt-7">
                <p className="text-base text-slate-800">
                  Rows add up to <span className="font-semibold tabular-nums">{plural(total.sum, 'case')}</span>
                </p>
                {total.matches === true && (
                  <p className="mt-1 inline-flex px-2.5 py-0.5 rounded-full text-sm font-semibold border bg-emerald-50 text-emerald-800 border-emerald-300"
                     data-testid="manifest-total-check">
                    Total matches
                  </p>
                )}
                {total.matches === false && (
                  <p className="mt-1 text-base text-amber-900" data-testid="manifest-total-check">
                    <span className="inline-flex px-2.5 py-0.5 rounded-full text-sm font-semibold border bg-amber-50 text-amber-900 border-amber-400">
                      Total differs
                    </span>{' '}
                    by {plural(Math.abs(total.printed - total.sum), 'case')} — check the rows against the paper. You can still save.
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>

        <div className="flex flex-wrap gap-3 justify-end px-4 sm:px-6 py-4 border-t border-slate-400 shrink-0 bg-white">
          {errors.form && <p role="alert" className="w-full sm:w-auto sm:mr-auto self-center text-sm text-red-600 font-medium">{errors.form}</p>}
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving} data-testid="manifest-save">
            {isEdit ? 'Save correction' : 'Save load manifest'}
          </Button>
        </div>
      </div>
    </div>
  );
}
