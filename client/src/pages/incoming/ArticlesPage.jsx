import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import { useRefreshListener } from '../../offline/refresh';
import Page, { SECTION_GAP } from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import SearchFilterBar from '../../components/ui/SearchFilterBar';
import ListCard from '../../components/ui/ListCard';
import BackLink from '../../components/ui/BackLink';
import Spinner from '../../components/ui/Spinner';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import FormField from '../../components/ui/FormField';
import Combobox from '../../components/ui/Combobox';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { WEBSITE } from '../../config/website';
import useLatestRead from '../../utils/useLatestRead';
import NavIcon from '../../components/layout/NavIcon';
import PriceChart from '../../components/priceHistory/PriceChart.jsx';
import PriceHistoryList from '../../components/priceHistory/PriceHistoryList.jsx';
import PriceMark from '../../components/priceHistory/PriceMark.jsx';
import { getCachedProducts } from '../../offline/catalogue.js';
import { checkIsOnline } from '../../offline/status.js';
import { loadArticlePrices, loadProductPriceHistory, removePair, savePair } from '../../offline/priceHistory.js';
import { articleHistory, articleRows, fmtDay, peso, searchArticles } from '../../utils/priceHistory.js';
import { productMatches } from '../../utils/productSearch';

// Inside Incoming: every Coca-Cola article ever entered on an SIV or paired with one of
// our products — "the inventory in the version of Coke's prices". Each row: the article
// number, its description as last printed, its latest MSRP and Discounted MSRP with
// their date, up or down since last time, and the product of ours it is paired with.
// It is also where pairs are kept: pair, change or remove one here. An article's graph
// draws Our price too — the listed price of the product it is paired with.

const productLabel = (p) => (p ? `${p.sku ? `${p.sku} · ` : ''}${p.product_name || p.name}` : '');

export const PAIR_WARNING = 'This applies to SIVs entered from now on. SIVs already entered keep the product '
  + 'their stock went to; correct one of those on its own if it needs to change.';

function Paired({ match, bare = false }) {
  if (!match) {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-semibold border bg-amber-50 text-amber-900 border-amber-400"
            data-testid="article-not-paired">
        Not paired
      </span>
    );
  }
  return (
    <span className="text-base text-slate-800 break-words" data-testid="article-paired-with">
      {!bare && 'Paired with '}<span className="font-semibold">{productLabel(match)}</span>
    </span>
  );
}

function Latest({ row }) {
  if (!row.latest) {
    return <span className="text-base text-slate-700">{row.frees.length ? 'Free goods only so far' : 'Not on an SIV yet'}</span>;
  }
  return (
    <span className="text-base text-slate-800">
      MSRP <span className="font-semibold tabular-nums whitespace-nowrap">{peso(row.latest.msrp)}</span>
      {' · '}Discounted <span className="font-semibold tabular-nums whitespace-nowrap">{peso(row.latest.discounted)}</span>
    </span>
  );
}

/**
 * Pair an article (or change its pair), with the plain warning above the Save button.
 * On the website (ADR 0027) the dialog reads our products itself when it opens, and a
 * read that fails says its line where the picker would be: never a list that is empty
 * or old.
 */
export function PairDialog({ row, products: given, onClose, onSaved, website = WEBSITE }) {
  const { addToast } = useToast();
  const [read, setRead] = useState(() => (website ? { loading: true, products: [], error: '' } : null));
  useEffect(() => {
    if (!website) return undefined;
    let live = true;
    api.get('/products')
      .then((rows) => { if (live) setRead({ loading: false, products: (rows || []).filter((p) => p.is_active), error: '' }); })
      .catch((err) => { if (live) setRead({ loading: false, products: [], error: err?.message || 'Failed to load products.' }); });
    return () => { live = false; };
  }, [website]);
  const products = read ? read.products : given;
  const pairedOf = (list) => (row.match ? list.find((p) => String(p.id) === String(row.match.product_id)) || null : null);
  const [chosen, setChosen] = useState(() => pairedOf(products));
  useEffect(() => {
    if (read && !read.loading) setChosen((c) => c || pairedOf(read.products));
  }, [read]); // eslint-disable-line react-hooks/exhaustive-deps
  const [saving, setSaving] = useState(false);
  const changing = Boolean(row.match);
  const unchanged = changing && chosen && String(chosen.id) === String(row.match.product_id);

  const save = async () => {
    setSaving(true);
    try {
      await savePair(row.articleNo, chosen.id, row.description);
      addToast(`Article ${row.articleNo} is now paired with ${productLabel(chosen)}.`, 'success');
      onSaved();
    } catch (err) {
      addToast(err.message || 'Could not save the pair. Check the connection and try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50"
         role="dialog" aria-modal="true" aria-labelledby="pair-title" data-testid="pair-dialog"
         onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white w-full sm:rounded-xl sm:max-w-lg max-h-[90vh] flex flex-col shadow-2xl">
        <div className="px-6 py-5 border-b border-slate-400 shrink-0">
          <h2 id="pair-title" className="text-xl font-bold text-slate-900">
            {changing ? 'Change which product this is' : 'Which of our products is this?'}
          </h2>
          <p className="text-base text-slate-700 mt-1">
            Article {row.articleNo}{row.description ? ` · ${row.description}` : ''}
          </p>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {changing && (
            <p className="text-base text-slate-800">Now paired with <span className="font-semibold">{productLabel(row.match)}</span>.</p>
          )}
          {read?.loading ? (
            <div className="flex justify-center py-6"><Spinner /></div>
          ) : read?.error ? (
            <p role="alert" data-testid="pair-products-error" className="text-base text-slate-700">{read.error}</p>
          ) : (
            <FormField label="Our product">
              <Combobox
                items={products}
                match={productMatches}
                value={chosen}
                displayValue={(p) => (p ? `${p.sku ? `${p.sku} · ` : ''}${p.name}` : '')}
                onSelect={setChosen}
                placeholder="Search our products…"
                inlineDropdown
                autoFocus
                renderRow={(p) => (
                  <span className="flex flex-col">
                    <span className="font-semibold text-slate-900">{p.sku || p.name}</span>
                    {p.sku && <span className="text-sm text-slate-600">{p.name}</span>}
                  </span>
                )}
              />
            </FormField>
          )}
          <p className="p-3 rounded-lg border border-amber-400 bg-amber-50 text-base text-amber-950" data-testid="pair-warning">
            {PAIR_WARNING}
          </p>
        </div>
        <div className="flex gap-3 justify-end px-6 py-4 border-t border-slate-400 shrink-0">
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} loading={saving} disabled={!chosen || unchanged} data-testid="pair-save">
            {changing ? 'Save the new pair' : 'Save pair'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** One article opened: its pair, the graph and the dated list. */
export function ArticlePanel({ row, products, readOnly, onClose, onChanged, website = WEBSITE }) {
  const { addToast } = useToast();
  const [pairing, setPairing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  // The paired product's own price history, for Our price: live, or as this device last
  // read it. Not read (offline, never opened): the two lines only.
  const pairedId = row.match?.product_id ?? null;
  const [paired, setPaired] = useState(null);
  useEffect(() => {
    let live = true;
    setPaired(null);
    if (pairedId === null) return undefined;
    loadProductPriceHistory(pairedId, { website })
      .then((res) => { if (live) setPaired(res.data); })
      .catch(() => {});
    return () => { live = false; };
  }, [pairedId, website]);
  const history = useMemo(
    () => articleHistory(row, { paired: paired && String(paired.product?.id) === String(pairedId) ? paired : null }),
    [row, paired, pairedId],
  );

  const remove = async () => {
    setBusy(true);
    try {
      await removePair(row.articleNo);
      addToast(`Article ${row.articleNo} is no longer paired.`, 'success');
      setRemoving(false);
      onChanged();
    } catch (err) {
      addToast(err.message || 'Could not remove the pair. Check the connection and try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40" onClick={onClose} aria-hidden="true" />
      <div className="fixed right-0 top-0 h-full w-full max-w-2xl z-40 bg-white shadow-2xl flex flex-col"
           role="dialog" aria-modal="true" aria-labelledby="article-title" data-testid="article-panel">
        <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-slate-400 shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-600 uppercase tracking-wide">Coca-Cola article</p>
            <h2 id="article-title" className="text-xl font-bold text-slate-900 break-words">{row.articleNo}</h2>
            {row.description && <p className="text-base text-slate-700 break-words">{row.description}</p>}
          </div>
          <button onClick={onClose} aria-label="Close"
                  className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700 hover:bg-slate-100
                             focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <section className="px-6 py-5 border-b border-slate-400 space-y-3" data-testid="article-pair">
            <p className="text-sm font-bold text-slate-600 uppercase tracking-wide">Paired with</p>
            <Paired match={row.match} bare />
            <div className="flex flex-wrap gap-2">
              <Button variant={row.match ? 'secondary' : 'primary'} onClick={() => setPairing(true)} disabled={readOnly}
                      data-testid="article-pair-button">
                {row.match ? 'Change pair' : 'Pair with our product'}
              </Button>
              {row.match && (
                <Button variant="secondary" onClick={() => setRemoving(true)} disabled={readOnly} data-testid="article-unpair-button">
                  Remove pair
                </Button>
              )}
            </div>
            {readOnly && <p className="text-base text-slate-700">Changing a pair needs a connection.</p>}
          </section>

          <section className="px-6 py-5" data-testid="article-history">
            <p className="text-sm font-bold text-slate-600 uppercase tracking-wide mb-1">Price history</p>
            <p className="text-base text-slate-700 mb-3">
              Per case. MSRP and Discounted MSRP as printed on each SIV{row.match ? '; Our price as listed on the paired product' : ''}.
            </p>
            {history.points.length === 0 && (
              <p className="mb-3 text-base text-slate-700">No paid SIV item with this article yet, so there is no price to show.</p>
            )}
            <PriceChart history={history} title={`Price history of article ${row.articleNo}`} />
            <div className="mt-4"><PriceHistoryList events={history.events} /></div>
          </section>
        </div>
      </div>

      {pairing && (
        <PairDialog row={row} products={products} website={website} onClose={() => setPairing(false)}
                    onSaved={() => { setPairing(false); onChanged(); }} />
      )}
      {removing && (
        <Modal title="Remove this pair?" onClose={() => setRemoving(false)} onConfirm={remove}
               confirmLabel="Remove pair" confirmVariant="danger" loading={busy}>
          <p>
            Article {row.articleNo} will no longer be paired with <span className="font-semibold">{productLabel(row.match)}</span>.
            The next SIV with this article will ask which of our products it is.
          </p>
          <p className="mt-3" data-testid="unpair-warning">{PAIR_WARNING}</p>
        </Modal>
      )}
    </>
  );
}

export default function ArticlesPage({ website = WEBSITE } = {}) {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [data, setData] = useState(null);
  const [fromCache, setFromCache] = useState(false);
  const [cachedAt, setCachedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  // The website only: the one line a failed read left (no copy is kept), shown where
  // the list would be.
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [openKey, setOpenKey] = useState(null);
  const [products, setProducts] = useState([]);
  const startRead = useLatestRead();

  const load = useCallback(({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const isLatest = startRead();
    return loadArticlePrices({ website })
      .then((res) => {
        if (website && res.fromCache && !isLatest()) return;
        setData(res.data); setFromCache(res.fromCache); setCachedAt(res.cachedAt); setLoadError('');
      })
      .catch((err) => {
        if (website) { if (isLatest()) setLoadError(err?.message || 'Failed to load the articles.'); }
        else if (!silent) addToast('Offline, and this device has not read the Coca-Cola articles yet. Connect once to see them.', 'error');
      })
      .finally(() => { if (website ? isLatest() : !silent) setLoading(false); });
  }, [addToast, website, startRead]);

  useEffect(() => { load(); }, [load]);
  // The pair dialog's products. The website reads them when the dialog opens (PairDialog)
  // and keeps no copy to fall back to (ADR 0027).
  useEffect(() => {
    if (website) return;
    api.get('/products')
      .then((rows) => rows.filter((p) => p.is_active))
      .catch(() => getCachedProducts())
      .then(setProducts)
      .catch(() => {});
  }, [website]);
  useRefreshListener(() => load({ silent: true }));

  const rows = useMemo(() => (data ? articleRows(data) : []), [data]);
  const shown = useMemo(() => searchArticles(rows, query), [rows, query]);
  const opened = openKey ? rows.find((r) => r.key === openKey) || null : null;
  const readOnly = fromCache || !checkIsOnline();

  return (
    <Page>
      <BackLink onClick={() => navigate('/incoming')} className="mb-1">Incoming Supplies</BackLink>
      <PageHeader
        title="Coca-Cola articles"
        subtitle="The latest MSRP and Discounted MSRP per case from the SIVs, and which of our products each article is paired with."
      />
      {fromCache && <OfflineBanner cachedAt={cachedAt} className={SECTION_GAP} />}
      <SearchFilterBar
        className={SECTION_GAP}
        value={query}
        onChange={setQuery}
        placeholder="Article number or description"
        ariaLabel="Find an article by its number or description"
        testId="articles-search"
      />

      {loading ? (
        <div className="flex items-center justify-center h-64"><Spinner size="lg" /></div>
      ) : loadError ? (
        <p role="alert" data-testid="articles-load-error" className="text-center text-slate-700 text-base py-20">{loadError}</p>
      ) : shown.length === 0 ? (
        <p className="text-center text-slate-600 text-base py-20" data-testid="articles-empty">
          {query.trim() ? 'No article matches your search.' : 'No Coca-Cola articles yet. They appear here once an SIV is entered.'}
        </p>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {/* Phone + upright-tablet cards */}
          <div className="lg:hidden divide-y divide-slate-200">
            {shown.map((r) => (
              <ListCard
                key={r.key}
                onClick={() => setOpenKey(r.key)}
                data-testid="article-row"
                data-article={r.articleNo}
                title={<>{r.articleNo}{r.description && <span className="block font-normal text-slate-700">{r.description}</span>}</>}
                badges={[
                  <Latest key="l" row={r} />,
                  r.change ? <PriceMark key="m" change={r.change} compact testId="article-change" firstText="First time" /> : null,
                  <Paired key="p" match={r.match} />,
                ]}
              />
            ))}
          </div>

          <table className="hidden lg:table w-full text-base">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider border-b border-slate-400">
                <th className="text-left px-5 py-3 font-semibold">Article</th>
                <th className="text-right px-5 py-3 font-semibold">MSRP</th>
                <th className="text-right px-5 py-3 font-semibold">Discounted MSRP</th>
                <th className="text-left px-5 py-3 font-semibold">Since last time</th>
                <th className="text-left px-5 py-3 font-semibold">Paired with</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.key} onClick={() => setOpenKey(r.key)}
                    className="border-t border-slate-300 hover:bg-blue-50 cursor-pointer transition-colors align-top">
                  <td className="px-5 py-4">
                    <p className="font-semibold text-slate-900">{r.articleNo}</p>
                    {r.description && <p className="text-slate-700">{r.description}</p>}
                  </td>
                  <td className="px-5 py-4 text-right tabular-nums whitespace-nowrap">
                    {r.latest ? peso(r.latest.msrp) : '—'}
                    {r.latest && <p className="text-sm text-slate-600">{fmtDay(r.latest.day)}</p>}
                  </td>
                  <td className="px-5 py-4 text-right tabular-nums whitespace-nowrap">{r.latest ? peso(r.latest.discounted) : '—'}</td>
                  <td className="px-5 py-4">
                    {r.change ? <PriceMark change={r.change} compact firstText="First time" /> : <span className="text-slate-600">—</span>}
                  </td>
                  <td className="px-5 py-4"><Paired match={r.match} bare /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {opened && (
        <ArticlePanel
          row={opened}
          products={products}
          website={website}
          readOnly={readOnly}
          onClose={() => setOpenKey(null)}
          onChanged={() => load({ silent: true })}
        />
      )}
    </Page>
  );
}
