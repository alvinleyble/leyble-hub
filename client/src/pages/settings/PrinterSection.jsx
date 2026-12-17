import React, { useCallback, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import Button from '../../components/ui/Button';
import { usePrinter } from '../../context/PrinterContext';
import SettingsSection, { SettingRow, AndroidOnlyNote } from './SettingsSection';
import { WEBSITE } from '../../config/website';
import { printerTestPageEscPos } from '../shared/listEscPos';
import {
  sendToSerialPrinter, serialResultText, logSerialFailure, rememberedPrinter, choosePrinter,
  printerKind, SERIAL_SENT, SERIAL_CHOSEN,
} from '../../utils/webSerialPrinter';

const TRANSPORT_LABELS = { bluetooth: 'Bluetooth', wifi: 'Wi-Fi' };

// Printer: the saved printer, Change printer (the same picker a first print opens) and
// Test print. Reads and drives PrinterContext only — nothing about how a receipt prints
// changes here. The developer preview has no printer plugin, so it says so. The website
// (ADR 0027 #5) chooses its printer through the browser's serial port and test-prints
// to it, the printer every receipt and list from the website goes to.
export default function PrinterSection({
  native = Capacitor.isNativePlatform(), website = WEBSITE, deviceSeries = null,
}) {
  return (
    <SettingsSection id="printer">
      {native ? (
        <ConnectedPrinterPanel deviceSeries={deviceSeries} />
      ) : website ? (
        <WebSerialTestPanel />
      ) : (
        <AndroidOnlyNote testId="settings-printer-web-note">
          Printer setup is available in the Android app. In a browser, receipts print
          through the browser&rsquo;s own print window.
        </AndroidOnlyNote>
      )}
    </SettingsSection>
  );
}

function ConnectedPrinterPanel({ deviceSeries }) {
  const { savedPrinter, openPicker, printTestPage } = usePrinter();
  return (
    <PrinterPanel
      printer={savedPrinter}
      onChange={() => openPicker()}
      onTest={() => printTestPage({ deviceSeries })}
    />
  );
}

// The website's printer card: the port the browser remembers (the printer every print
// from the website goes to), Choose / Change printer (the browser's chooser) and Test
// print (the test page the tablets print). Each answer is one short line on screen.
// `serial` stands in for navigator.serial in tests.
export function WebSerialTestPanel({ serial }) {
  const opts = serial === undefined ? undefined : { serial };
  const [port, setPort] = useState(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);

  const refresh = useCallback(async () => setPort(await rememberedPrinter(opts)), [serial]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [refresh]);

  const handleChoose = async () => {
    setResult(null);
    const answer = await choosePrinter(opts);
    if (answer.status === SERIAL_CHOSEN) setPort(answer.port);
    else setResult(answer);
  };

  const handleTest = async () => {
    setSending(true);
    setResult(null);
    try {
      const bytes = printerTestPageEscPos();
      const answer = await sendToSerialPrinter(bytes, opts);
      logSerialFailure(answer);
      setResult(answer);
      await refresh();
    } finally {
      setSending(false);
    }
  };

  const ok = result?.status === SERIAL_SENT;
  const kind = printerKind(port);
  return (
    <>
      {port ? (
        <dl>
          <SettingRow label="Printer" testId="settings-printer-web-chosen">
            Chosen
            {kind && <span className="ml-2 text-base font-normal text-slate-600">{kind}</span>}
          </SettingRow>
        </dl>
      ) : (
        <p className="text-base text-slate-700" data-testid="settings-printer-web-none">
          No printer chosen.
        </p>
      )}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={handleChoose}
          data-testid="settings-printer-web-choose"
        >
          {port ? 'Change printer' : 'Choose printer'}
        </Button>
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={handleTest}
          loading={sending}
          data-testid="settings-printer-web-test"
        >
          Test print
        </Button>
      </div>
      {result && (
        <p
          role="status"
          data-testid="settings-printer-web-result"
          className={`mt-4 rounded-lg border px-4 py-3 text-base font-semibold ${
            ok
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-red-300 bg-red-50 text-red-900'
          }`}
        >
          {serialResultText(result)}
        </p>
      )}
    </>
  );
}

// The presentational half, so the native layout is testable without the plugin.
export function PrinterPanel({ printer, onChange, onTest }) {
  const [testing, setTesting] = useState(false);
  const saved = Boolean(printer?.address);

  const handleTest = async () => {
    setTesting(true);
    try { await onTest(); } finally { setTesting(false); }
  };

  return (
    <>
      {saved ? (
        <dl>
          <SettingRow label="Saved printer" testId="settings-printer-name">
            {printer.name || 'Printer'}
          </SettingRow>
          <SettingRow label="Connection" testId="settings-printer-connection">
            {TRANSPORT_LABELS[printer.type] || 'Bluetooth'}
            <span className="ml-2 font-mono text-base font-normal text-slate-500">
              {printer.type === 'wifi' ? `${printer.address}:${printer.port || 9100}` : printer.address}
            </span>
          </SettingRow>
        </dl>
      ) : (
        <p className="text-base text-slate-700" data-testid="settings-printer-none">
          No printer saved yet. The first receipt you print will ask you to choose one.
        </p>
      )}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <Button
          variant="secondary"
          className="w-full sm:w-auto"
          onClick={onChange}
          data-testid="settings-printer-change"
        >
          {saved ? 'Change printer' : 'Choose printer'}
        </Button>
        {saved && (
          <Button
            variant="secondary"
            className="w-full sm:w-auto"
            onClick={handleTest}
            loading={testing}
            data-testid="settings-printer-test"
          >
            Test print
          </Button>
        )}
      </div>
    </>
  );
}
