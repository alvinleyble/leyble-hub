import React, { useState } from 'react';
import Button from '../../components/ui/Button';
import Combobox from '../../components/ui/Combobox';
import FormField from '../../components/ui/FormField';
import { productMatches } from '../../utils/productSearch';

// The match question: "which of our products is this article number?"
//
// Asked at confirmation, once per article number this store has never matched, and
// again only when someone taps "Change" on a line. The answer is remembered on the
// server (supplier_article_matches) and applied on every device after that.
//
// `questions`: [{ key, article_no, description, product_id? }] — one per article.
// `onAnswer(answers)`: { [key]: productId } once every question has an answer.
export default function ArticleMatchModal({ questions, products, onAnswer, onClose, title, confirmLabel }) {
  const [answers, setAnswers] = useState(() => Object.fromEntries(
    questions.map((q) => [q.key, q.product_id ? String(q.product_id) : ''])
  ));
  const productById = new Map(products.map((p) => [String(p.id), p]));
  const allAnswered = questions.every((q) => answers[q.key]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50"
      role="dialog" aria-modal="true" aria-labelledby="match-title"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      data-testid="siv-match-question"
    >
      <div className="bg-white w-full sm:rounded-xl sm:max-w-lg max-h-[90vh] flex flex-col shadow-2xl">
        <div className="px-6 py-5 border-b border-slate-400 shrink-0">
          <h2 id="match-title" className="text-xl font-bold text-slate-900">
            {title || (questions.length === 1 ? 'Which of our products is this?' : 'Which of our products are these?')}
          </h2>
          <p className="text-base text-slate-600 mt-1">
            Asked once. Every tablet remembers the answer for the next SIV.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {questions.map((q, qi) => {
            const chosen = productById.get(answers[q.key]);
            return (
              <div key={q.key} className="p-4 rounded-lg border border-slate-300 bg-slate-50">
                <p className="text-base font-semibold text-slate-900">
                  Article {q.article_no}
                </p>
                {q.description && <p className="text-base text-slate-700">{q.description}</p>}
                <FormField label="Our product" className="mt-3">
                  <Combobox
                    items={products}
                    match={productMatches}
                    value={chosen || null}
                    displayValue={(p) => (p ? `${p.sku ? `${p.sku} · ` : ''}${p.name}` : '')}
                    onSelect={(p) => setAnswers((a) => ({ ...a, [q.key]: String(p.id) }))}
                    placeholder="Search our products…"
                    inlineDropdown
                    autoFocus={qi === 0}
                    renderRow={(p) => (
                      <span className="flex flex-col">
                        <span className="font-semibold text-slate-900">{p.sku || p.name}</span>
                        {p.sku && <span className="text-sm text-slate-600">{p.name}</span>}
                      </span>
                    )}
                  />
                </FormField>
                {chosen && (
                  <p className="text-sm text-slate-600 mt-2">
                    Stock is counted in {chosen.unit || 'case'} — each case on the SIV adds 1.
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex gap-3 justify-end px-6 py-4 border-t border-slate-400 shrink-0">
          <Button variant="secondary" onClick={onClose}>Back to the SIV</Button>
          <Button onClick={() => onAnswer(answers)} disabled={!allAnswered}>
            {confirmLabel || 'Remember and confirm'}
          </Button>
        </div>
      </div>
    </div>
  );
}
