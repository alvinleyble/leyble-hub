import React, { useEffect, useState } from 'react';
import { getDeviceReceiptSummary } from '../../offline/station';
import { subscribeOutbox } from '../../offline/outbox';
import SettingsSection, { SettingRow } from './SettingsSection';
import { WEBSITE } from '../../config/website';

// Reads who this device numbers receipts as for the signed-in person, and re-reads when
// a Save issues a number (every issued receipt lands in the outbox) or the account
// switches. Read-only: numbering is untouched.
export function useDeviceReceiptSummary(userId) {
  const [summary, setSummary] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      getDeviceReceiptSummary()
        .then((s) => { if (alive) setSummary(s); })
        .catch(() => { if (alive) setSummary({ series: null, lastReceiptNumber: null }); });
    };
    load();
    const unsubscribe = subscribeOutbox((event) => { if (event?.type === 'enqueue') load(); });
    return () => { alive = false; unsubscribe(); };
  }, [userId]);
  return summary;
}

export default function DeviceSection({ summary, website = WEBSITE }) {
  return (
    <SettingsSection id="device">
      {website ? (
        // ADR 0027 — the website makes no orders, so it is never given a receipt number.
        <p className="text-base text-slate-700" data-testid="settings-device-website">
          The website does not make receipts, so it has no receipt number. Orders are made
          on the tablets.
        </p>
      ) : !summary ? (
        <p className="text-base text-slate-500">Loading…</p>
      ) : summary.series ? (
        <>
          <dl>
            <SettingRow label="Receipts from this device" testId="settings-device-series">
              {summary.series}
            </SettingRow>
            <SettingRow label="Last receipt" testId="settings-device-last-receipt">
              {summary.lastReceiptNumber || 'None yet'}
            </SettingRow>
          </dl>
          <p className="mt-2 text-base text-slate-600">
            Every receipt this device prints for you starts with {summary.series}.
          </p>
        </>
      ) : (
        <p className="text-base text-slate-700" data-testid="settings-device-unregistered">
          This device has no receipt number yet. Connect to the internet once while signed
          in and it will set itself up.
        </p>
      )}
    </SettingsSection>
  );
}
