import React, { useMemo, useState } from 'react';
import Button from '../../components/ui/Button';
import Combobox from '../../components/ui/Combobox';
import FormField from '../../components/ui/FormField';
import { Badge } from '../../components/ui/Badge';
import NavIcon from '../../components/layout/NavIcon';
import { productMatches } from '../../utils/productSearch';
import { suggestionFor } from '../../offline/articleMatches.js';
import { candidatesFor } from './articleCandidates.js';

// The match question: "which of our products is this article number?"
//
// Asked at confirmation, once per article number this store has never matched, and
// again only when someone taps "Change" on a line. The answer is remembered on the
// server (supplier_article_matches) and applied on every device after that.
//
// Each question comes with up to three likely products, the best first, each one tap
// (articleCandidates.js): the owner's suggested pair for that article (migration 069),
// marked as not yet confirmed, then products whose name fits the printed description.
// A tap only chooses; nothing is remembered until the button below is pressed. The full
// product search is one tap away ("Another product"), and is open from the start when
// there is nothing to offer.
//
// `questions`: [{ key, article_no, description, product_id? }] — one per article.
// `suggestions`: the suggested pairs (loadArticleSuggestions), or nothing.
// `onAnswer(answers)`: { [key]: productId } once every question has an answer.
// `listError`: the website only (ADR 0027): the line the products' read left when it
// failed. It stands in place of the questions, and nothing can be answered.
export default function ArticleMatchModal({
  questions, products, suggestions = null, onAnswer, onClose, title, confirmLabel, listError = '',
}) {
  const [answers, setAnswers] = useState(() => Object.fromEntries(
    questions.map((q) => [q.key, q.product_id ? String(q.product_id) : ''])
  ));
  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);
  const offered = useMemo(() => Object.fromEntries(questions.map((q) => [
    q.key,
    candidatesFor(q, { suggestion: suggestionFor(suggestions, q.article_no), products }),
  ])), [questions, suggestions, products]);
  // The search is open where nothing is offered, or where the answer is not one offered.
  const [searching, setSearching] = useState({});
  const allAnswered = questions.every((q) => answers[q.key]);
  const choose = (key, id) => setAnswers((a) => ({ ...a, [key]: String(id) }));
  const firstSearch = questions.findIndex((q) => !offered[q.key]?.length);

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
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
          {listError && (
            <p role="alert" data-testid="siv-match-list-error" className="text-base text-slate-700">{listError}</p>
          )}
          {!listError && questions.map((q, qi) => {
            const chosen = productById.get(answers[q.key]);
            const candidates = offered[q.key] || [];
            const chosenOffered = candidates.some((c) => String(c.product.id) === answers[q.key]);
            const showSearch = !candidates.length || searching[q.key] || (chosen && !chosenOffered);
            return (
              <div key={q.key} className="p-4 rounded-lg border border-slate-300 bg-slate-50" data-testid="siv-match-item">
                <p className="text-base font-semibold text-slate-900">
                  Article {q.article_no}
                </p>
                {q.description && <p className="text-base text-slate-700 break-words">{q.description}</p>}

                {candidates.length > 0 && (
                  <div className="mt-3">
                    <p className="text-base font-semibold text-slate-800" id={`match-offer-${qi}`}>
                      {candidates.length === 1 ? 'Likely product — tap it to choose' : 'Likely products — tap one to choose'}
                    </p>
                    <ul className="mt-2 space-y-2" aria-labelledby={`match-offer-${qi}`}>
                      {candidates.map((c) => {
                        const on = String(c.product.id) === answers[q.key];
                        return (
                          <li key={c.product.id}>
                            <button
                              type="button"
                              aria-pressed={on}
                              onClick={() => choose(q.key, c.product.id)}
                              data-testid={c.source === 'suggested' ? 'siv-match-suggested' : 'siv-match-candidate'}
                              className={`w-full min-h-[56px] text-left rounded-lg border-2 px-3 py-2 flex items-center gap-3
                                          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2
                                          ${on ? 'border-blue-700 bg-blue-50' : 'border-slate-300 bg-white hover:bg-slate-100'}`}
                            >
                              <span className="flex-1 min-w-0">
                                <span className="block text-base font-semibold text-slate-900 break-words">
                                  {c.product.sku ? `${c.product.sku} · ` : ''}{c.product.name}
                                </span>
                                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                                  {c.source === 'suggested'
                                    ? <><span className="text-sm text-slate-700">From your list</span><Badge variant="warning">Not yet confirmed</Badge></>
                                    : <span className="text-sm text-slate-700">Fits the printed name: {c.why}</span>}
                                </span>
                              </span>
                              <span className={`shrink-0 w-8 h-8 rounded-full border-2 flex items-center justify-center
                                                ${on ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-400 bg-white'}`}>
                                {on && <NavIcon name="check" className="w-5 h-5" />}
                                <span className="sr-only">{on ? 'Chosen' : 'Not chosen'}</span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {!showSearch && (
                      <Button variant="ghost" size="sm" className="mt-2 -ml-2 text-blue-800 underline"
                              onClick={() => setSearching((s) => ({ ...s, [q.key]: true }))}
                              data-testid="siv-match-search-open">
                        <NavIcon name="search" className="w-5 h-5" /> Another product
                      </Button>
                    )}
                  </div>
                )}

                {showSearch && (
                  <FormField label={candidates.length ? 'Another product' : 'Our product'} className="mt-3">
                    <Combobox
                      items={products}
                      match={productMatches}
                      value={chosen && !chosenOffered ? chosen : null}
                      displayValue={(p) => (p ? `${p.sku ? `${p.sku} · ` : ''}${p.name}` : '')}
                      onSelect={(p) => choose(q.key, p.id)}
                      placeholder="Search our products…"
                      inlineDropdown
                      autoFocus={candidates.length ? Boolean(searching[q.key]) : qi === firstSearch}
                      renderRow={(p) => (
                        <span className="flex flex-col">
                          <span className="font-semibold text-slate-900">{p.sku || p.name}</span>
                          {p.sku && <span className="text-sm text-slate-600">{p.name}</span>}
                        </span>
                      )}
                    />
                  </FormField>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex gap-3 justify-end px-6 py-4 border-t border-slate-400 shrink-0">
          <Button variant="secondary" onClick={onClose}>Back to the SIV</Button>
          <Button onClick={() => onAnswer(answers)} disabled={!allAnswered || Boolean(listError)} data-testid="siv-match-remember">
            {confirmLabel || 'Remember and confirm'}
          </Button>
        </div>
      </div>
    </div>
  );
}
