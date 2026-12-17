import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import NavIcon from '../../components/layout/NavIcon';
import Page from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import { usePrinter } from '../../context/PrinterContext';
import { getAppInfo } from '../../version/appVersion';
import ShowEverythingSwitch from './ShowEverythingSwitch';
import PartnerKonnectLoginRow from './PartnerKonnectLoginRow';
import ArDailyReadingRow from './ArDailyReadingRow';
import { WEBSITE } from '../../config/website';
import { rememberedPrinter } from '../../utils/webSerialPrinter';

// The Settings screen itself: one row per sub-setting — icon, name, a one-line summary
// and a chevron. Tapping a row opens that sub-setting on its own screen
// (/settings/<id>); nothing is expanded here. Under the list sits the one switch that
// lives on this screen itself, "Show everything".
export const SETTINGS_SCREENS = [
  { id: 'profile', title: 'Profile',     icon: 'profile' },
  { id: 'printer', title: 'Printer',     icon: 'printer' },
  { id: 'device',  title: 'This device', icon: 'device' },
  { id: 'about',   title: 'About',       icon: 'about' },
];

function useAboutSummary(native) {
  const [summary, setSummary] = useState(native ? '' : 'Shown in the Android app');
  useEffect(() => {
    if (!native) return undefined;
    let alive = true;
    getAppInfo()
      .then((info) => { if (alive && info) setSummary(`Version ${info.version} · build ${info.build}`); })
      .catch(() => {});
    return () => { alive = false; };
  }, [native]);
  return summary;
}

// Only the native build has a printer plugin to ask; kept in its own component so the
// web list never reaches for PrinterContext.
function SavedPrinterName() {
  const { savedPrinter } = usePrinter();
  return savedPrinter?.address ? (savedPrinter.name || 'Printer') : 'Not set';
}

// The website's printer is the port the browser remembers (webSerialPrinter.js).
function WebPrinterSummary({ serial }) {
  const [chosen, setChosen] = useState(null);
  useEffect(() => {
    let alive = true;
    rememberedPrinter(serial === undefined ? undefined : { serial })
      .then((port) => { if (alive) setChosen(Boolean(port)); });
    return () => { alive = false; };
  }, [serial]);
  if (chosen === null) return '';
  return chosen ? 'Chosen' : 'Not set';
}

export default function SettingsList({
  userName, userId = null, receiptSummary, native = Capacitor.isNativePlatform(), website = WEBSITE,
  serial,
}) {
  const about = useAboutSummary(native);

  const summaries = {
    profile: userName,
    printer: native ? <SavedPrinterName />
      : website ? <WebPrinterSummary serial={serial} /> : 'Set up in the Android app',
    device: website ? 'No receipt number'
      : !receiptSummary ? '' : (receiptSummary.series || 'Not set up yet'),
    about,
  };

  return (
    // Same page frame and header as every other screen (UI audit F23: this was the
    // one page drawn as a centred column); the list itself keeps a readable width.
    <Page>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className="max-w-3xl">
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {SETTINGS_SCREENS.map(({ id, title, icon }) => (
            <li key={id}>
              <Link
                to={`/settings/${id}`}
                className="flex min-h-[72px] items-center gap-4 px-5 py-3 hover:bg-slate-50 active:bg-slate-100
                           focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                data-testid={`settings-row-${id}`}
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700">
                  <NavIcon name={icon} className="h-6 w-6" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-semibold text-slate-900">{title}</span>
                  <span className="block break-words text-base text-slate-600" data-testid={`settings-row-${id}-summary`}>
                    {summaries[id]}
                  </span>
                </span>
                <NavIcon name="chevronRight" className="h-5 w-5 shrink-0 text-slate-500" />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <ShowEverythingSwitch />
      <ArDailyReadingRow />
      {native && userId !== null && <PartnerKonnectLoginRow userId={userId} />}
    </Page>
  );
}
