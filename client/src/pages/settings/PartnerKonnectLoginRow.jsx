import React, { useEffect, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { useToast } from '../../components/ui/Toast';
import { forgetSavedLogin, hasSavedLogin } from '../incoming/partnerkonnect/portal.js';

// "Forget the saved PartnerKonnect login": shown only when the signed-in person has a
// login saved for one-tap sign-in on this phone (PartnerKonnectPlugin keeps it,
// encrypted by Android). Forgetting it deletes it from the phone; the next sign-in to
// PartnerKonnect is typed on its own page.
export default function PartnerKonnectLoginRow({ userId, check = hasSavedLogin, forget = forgetSavedLogin }) {
  const { addToast } = useToast();
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    check(userId).then((s) => { if (alive) setSaved(Boolean(s)); }).catch(() => {});
    return () => { alive = false; };
  }, [userId, check]);

  if (!saved) return null;

  const tap = async () => {
    try {
      await forget(userId);
      setSaved(false);
      addToast('The saved PartnerKonnect login was forgotten.', 'success');
    } catch {
      addToast("The saved PartnerKonnect login couldn't be forgotten.", 'error');
    }
  };

  return (
    <section className="mt-4 max-w-3xl md:mt-6" aria-label="PartnerKonnect login">
      <button
        type="button"
        onClick={tap}
        data-testid="settings-pk-forget"
        className="flex w-full min-h-[72px] items-center gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3
                   text-left shadow-sm hover:bg-slate-50 active:bg-slate-100
                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-red-50 text-red-700">
          <NavIcon name="fingerprint" className="h-6 w-6" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-semibold text-red-800">Forget the saved PartnerKonnect login</span>
          <span className="block break-words text-base text-slate-600">
            Saved on this phone for one-tap sign-in. After this, type it on PartnerKonnect's page.
          </span>
        </span>
      </button>
    </section>
  );
}
