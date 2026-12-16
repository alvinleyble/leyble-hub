// The one "What's new" showcase this build carries (ADR 0025). Only the latest is kept:
// a newer showcase REPLACES this file and the clips beside it, never adds a second.
// How to make the next one: docs/operations/whats-new-showcase.md.
//
// Limits, enforced by client/test/whats-new-showcase.test.mjs (the build fails past them):
// at most 8 slides; each a clip, a description for screen readers and at most two
// sentences of plain English naming buttons exactly as the app labels them; the clips
// together under 5 MB. The clips are made by client/scripts/whats-new/record.mjs from
// made-up data only.
import addPapers from './clips/1-add-papers.webp';
import whatWasPicked from './clips/2-what-was-picked.webp';
import oneCardPerSiv from './clips/3-one-card-per-siv.webp';
import returnsSuggested from './clips/4-returns-suggested.webp';
import whatTheArShouldAsk from './clips/5-what-the-ar-should-ask.webp';
import confirm from './clips/6-confirm.webp';
import finishLater from './clips/7-finish-later.webp';
import theArTab from './clips/8-the-ar-tab.webp';

export const SHOWCASE = {
  // A new showcase needs a new id: the id is what each account is remembered to have seen.
  id: '2026-12-incoming-by-photo',
  feature: 'Incoming Supplies by photo',
  // Incoming Supplies shows whichever way Settings' "Show everything" is set.
  isVisible: () => true,
  slides: [
    {
      clip: addPapers,
      description: 'Incoming Supplies with the + New SIV button marked, then its menu with Camera and Gallery marked; four photos are sent to To enter and Done is tapped; To enter is tapped, then Open, and the four photos are read one by one on the Papers by photo screen.',
      text: 'On Incoming Supplies, tap + New SIV, then Camera or Gallery for every page, then Done. The photos wait in To enter: tap Open there, on any device, and the app reads each one.',
    },
    {
      clip: whatWasPicked,
      description: 'The Papers by photo screen after reading: the What was picked box says 2 SIVs and 1 load manifest, and the load manifest photo is marked as set aside.',
      text: 'When the reading is done, What was picked says what the app found and names each photo. A load manifest is set aside and is not entered.',
    },
    {
      clip: oneCardPerSiv,
      description: 'An SIV card on the review: its Clean badge, its Delivery No and the Show and edit every value button are marked in turn.',
      text: 'Each SIV gets its own card with its Delivery No and total, marked Clean when its figures add up. Tap Show and edit every value to check any number against the paper.',
    },
    {
      clip: returnsSuggested,
      description: 'Returns suggested from the RETURNS box on the paper, one full case and two empties; Use these returns is tapped and the rows appear under Returns.',
      text: 'Returns are suggested from what was written in the RETURNS box on the paper. Check them against the paper, then tap Use these returns.',
    },
    {
      clip: whatTheArShouldAsk,
      description: 'The What the AR should ask section of an SIV card, with the amount the AR should ask and its due date marked.',
      text: 'What the AR should ask works out the amount after returns, with its due date. Check it against the AR.',
    },
    {
      clip: confirm,
      description: 'Confirm is tapped; the question Which of our products is this? offers the likely product, which is picked, then Remember and confirm; the SIVs are entered.',
      text: 'Tap Confirm to enter every clean SIV and add its stock. A new article number is asked about once: tap the likely product, then Remember and confirm.',
    },
    {
      clip: finishLater,
      description: 'Photos of another SIV are opened from To enter and read, then the screen is closed; To enter shows them still waiting, Open here, with the Open button marked.',
      text: 'If you are not finished, close the screen and the photos wait in To enter. Tap Open there to pick up where you left off.',
    },
    {
      clip: theArTab,
      description: 'The Dashboard with the AR tab marked, its red 1 past due badge beside it; AR is tapped and Still to pay, To pay by Friday with its past due bill, and Billed and paid by week are marked in turn.',
      text: 'On the Dashboard, tap AR to see what the AR still asks and what to pay by the week\'s last banking day. A red past due means a bill has gone late.',
    },
  ],
};
