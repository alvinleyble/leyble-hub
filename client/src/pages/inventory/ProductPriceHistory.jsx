import React, { useEffect, useMemo, useState } from 'react';
import OfflineBanner from '../../components/ui/OfflineBanner';
import Spinner from '../../components/ui/Spinner';
import PriceChart from '../../components/priceHistory/PriceChart.jsx';
import PriceHistoryList from '../../components/priceHistory/PriceHistoryList.jsx';
import { loadProductPriceHistory } from '../../offline/priceHistory.js';
import { productHistory } from '../../utils/priceHistory.js';
import { WEBSITE } from '../../config/website';

// "Price history" on a product in Inventory: Coca-Cola's MSRP and Discounted MSRP from
// the SIVs entered under this product, beside Our price — the product's own listed
// price, exactly as listed. Part of Incoming Supplies, so shown whichever way Settings'
// "Show everything" is set, like the rest of Incoming.
//
// Readable without a connection from the copy this device held the last time this
// product's history was opened (behind the banner naming its age). The website keeps no
// copy (ADR 0027): there a read that fails says its line.

export default function ProductPriceHistory({ productId, listedPrice, website = WEBSITE }) {
  const [state, setState] = useState({ loading: true, data: null, fromCache: false, cachedAt: null, failed: false, reason: '' });

  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: !s.data }));
    loadProductPriceHistory(productId, { website })
      .then((res) => { if (live) setState({ loading: false, failed: false, reason: '', ...res }); })
      .catch((err) => {
        if (live) setState({ loading: false, data: null, fromCache: false, cachedAt: null, failed: true, reason: err?.message || '' });
      });
    return () => { live = false; };
    // A saved change to Our price reloads it, so the new step shows at once.
  }, [productId, listedPrice, website]);

  const history = useMemo(() => (state.data ? productHistory(state.data) : null), [state.data]);


  return (
    <section className="px-6 py-5 border-b border-slate-400" data-testid="product-price-history">
      <p className="text-sm font-bold text-slate-600 uppercase tracking-wide mb-1">Price history</p>
      <p className="text-base text-slate-700 mb-3">
        Per case. MSRP and Discounted MSRP as printed on Coca-Cola's SIVs; Our price as listed on this product.
      </p>

      {state.loading ? (
        <div className="flex justify-center py-10"><Spinner /></div>
      ) : !history ? (
        <p className="text-base text-slate-700" data-testid="price-history-offline">
          {website
            ? (state.reason || 'Failed to load the price history.')
            : 'The price history needs a connection the first time it is opened on this device.'}
        </p>
      ) : (
        <>
          {state.fromCache && <OfflineBanner cachedAt={state.cachedAt} className="mb-3" />}
          {!history.hasSiv && (
            <p className="mb-3 p-3 rounded-lg border border-blue-300 bg-blue-50 text-base text-blue-950" data-testid="price-history-no-siv">
              No SIV with this product yet. Coca-Cola's MSRP and Discounted MSRP appear here once an SIV with this product is entered.
            </p>
          )}
          <PriceChart history={history} title="Price history of this product" />
          <div className="mt-4">
            <PriceHistoryList events={history.events} showArticle />
          </div>
        </>
      )}
    </section>
  );
}
