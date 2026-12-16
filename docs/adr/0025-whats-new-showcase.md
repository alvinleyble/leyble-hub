# "What's New": One Showcase, Packed in the App, Shown Once per Person per Device

**Status:** Settled (2026-12-15).  
**Origin:** The owner, 2026-12-15: "Whenever we deploy a new feature that's worth showing to them, I wanna have like a popup window when they open the app the first time after they update to the latest version, and the latest version will show a short tutorial (gifs what the new feature is all about, if there's a lot of gifs then scroll left to right, but the amount of left to right gifs should be maximum of 8 only. then the text under is limited to two sentences, the gif itself can have annotations like arrows, boxes, shapes, texts, whichever would help. [...] it should only be shown once. if the user wants to re-show it or re-view it, they can go to settings>about and tap the version & build once. but that only shows the latest new feature showcase." Settled question by question the same day; the full record, with what was considered at each step, is kept beside the task that built it.  
**Code:** the showcase [`client/src/whatsNew/showcase.js`](../../client/src/whatsNew/showcase.js) and its clips in `client/src/whatsNew/clips/`, when it opens [`client/src/whatsNew/WhatsNew.jsx`](../../client/src/whatsNew/WhatsNew.jsx), the popup [`WhatsNewModal.jsx`](../../client/src/whatsNew/WhatsNewModal.jsx), what was seen [`seen.js`](../../client/src/whatsNew/seen.js), the About row [`AboutSection.jsx`](../../client/src/pages/settings/AboutSection.jsx), the recording [`client/scripts/whats-new/`](../../client/scripts/whats-new/record.mjs), the limits and behaviour [`client/test/whats-new-showcase.test.mjs`](../../client/test/whats-new-showcase.test.mjs)  
**See also:** [How to make the next showcase](../operations/whats-new-showcase.md), [ADR 0007](0007-native-storage-for-device-state.md)

## Context

The app reaches the store only as an Android update, and the owners learn a new screen by
finding it. Nothing showed them what an update brought. The tablet is now the main device
(Josie has one, Luis will next week), and the app is used on it held sideways.

## Decision

1. **Shown once per person on each device.** The device remembers, per account, which
   showcase that account has seen (`v25.whatsNew.seen`, `{ [account]: showcaseId }`, in
   the device's own storage, ADR 0007). It works offline and needs nothing on the server.
   It survives sign-out and switching accounts; a second person on the same tablet gets
   their own once. It is recorded the moment the popup opens: closing it at any slide
   counts as shown.
2. **The slides are packed inside the app update, and only the latest showcase is kept.**
   The app carries one showcase. A newer one replaces it — its id, slides and clips — and
   the old clips are deleted. Someone who skips versions sees only the newest. Correcting
   a slide needs a new build.
3. **A worker makes each showcase, and it ships without the owner's review.** With no
   review, the guard rails carry the weight: made-up data only, and the limits enforced
   by a test that fails the build.
4. **Firstmate decides which features get a showcase**, at each release, and says so in
   the landing note: anything that changes what the store's people tap or see. Fixes and
   behind-the-scenes work get none.
5. **One recording per slide, made on the tablet; a phone shows the same recording fitted
   to its screen.** "Just make it fit, do not scale": the clip is shown whole inside the
   width there is, in its own proportions — never stretched, cropped or zoomed, never
   larger than its own size — and no second phone-sized version is made.
6. **Recorded with the tablet held sideways**, 1280 × 800, the way the store uses it. On an
   upright phone that is a short strip, so the two sentences under it carry the message
   on their own, and the words drawn on a clip are at least 44 px tall in the recording
   (about 12 px at 360 wide) with thick strokes.
7. **The text is plain short English**, at most two sentences a slide, naming buttons
   exactly as the app labels them.
8. **The first showcase is Incoming Supplies by photo**: adding papers by photo, what was
   picked, one card per SIV, Returns suggested, what the AR should ask, Confirm and the
   product question, and finishing later — 7 slides.
9. **A showcase for a hidden feature waits until the feature is visible on that device.**
   Incoming Supplies shows only with Settings' "Show everything" on; with it off nothing
   opens. When it is turned on, the showcase opens once, the first time Incoming is
   visible on that device for that person. The rule is general: each showcase carries
   the condition under which its feature is visible.
   *Amended 2026-12-16:* Incoming Supplies is now shown with the switch off too, so the
   first showcase's condition is always met and it opens on every device. The rule
   itself stands for any later showcase of a feature behind the switch.

What follows, decided by firstmate and read back to the owner:

- It opens when someone is signed in, the first-time download has finished, the launch
  version check has answered, its feature is visible, and this account has not seen it on
  this device. That is looked at again at app open, sign-in, an account switch and when
  "Show everything" changes. It never opens over the sign-in screen, the first-time
  download or the must-update screen: the popup lives inside the signed-in shell below all
  three, so none of them renders it.
- Titled "What's new", with a close button from the first slide, dots and "2 of 7" for
  the position, and a Next button that reads "Done" on the last slide. Slides change by a
  swipe, Next / Back or the arrow keys; nothing moves on its own.
- A showcase does not expire: it shows once to anyone who has not seen it until a newer
  one replaces it.
- The staging app shows showcases exactly as production does, so a showcase is first seen
  on staging.
- **Settings > About:** when this device can show the showcase, the "Version X · build N"
  row is a button that says "Tap to see what's new", and one tap opens the showcase again
  from its first slide. When there is nothing this device can show, the row is as it was
  and a tap does nothing. The browser build has no version row, so it has no way back in.
- **The clip format is a looping animated WebP**, not a literal `.gif`. It is shown with
  an ordinary `<img>`, which the Android WebView animates with no autoplay rule (a
  `<video>` must be muted, inline and allowed to autoplay, and starts black until it
  loads). Animated WebP keeps the screen's text sharp at a fraction of a GIF's size and
  colours — the 7 clips of the first showcase come to about 0.5 MB — and the machine's own
  ffmpeg writes it (libwebp), so nothing is added to the app.
- **Recordings are made by a script**, `client/scripts/whats-new/record.mjs`: it drives
  the real app in Chrome at 1280 × 800 against a made-up server in the browser (no
  database, no backend), with the stand-in text reader and the stand-in second reader, and
  draws the arrows, boxes and words over the page. Running it again remakes the showcase.
  The camera, the gallery picker and the fingerprint exist only in the Android app and are
  left out: "Choose photos" hands the made-up papers straight back.
- **The limits are a test** (`client/test/whats-new-showcase.test.mjs`): one showcase and
  no clip beside its own; 1 to 8 slides; each with a clip, a description for screen
  readers and at most two sentences; every clip an animated WebP 1280 × 800; under 5 MB.

## Considered

- **Once per device, whoever opens it first.** Rejected: when someone else opens a store
  tablet first after the update, the person who uses it every day never sees it.
- **Once per person across devices, remembered on the server.** Rejected: it needs a
  connection at that moment and server work, to save one repeat viewing.
- **Slides downloaded from the server when the popup opens**, or packed in the app and
  replaceable from the server. Rejected: with no signal there is nothing to show, it needs
  retry logic, and the replaceable kind is the most work for a flexibility nobody asked for.
- **The owner approves the finished slides on staging first** (firstmate's recommendation),
  or records the clips for a worker to annotate. Not chosen.
- **The owner names the feature each time**, or **every release gets a showcase**. Not
  chosen: a popup for a fix teaches people to close it unread.
- **One recording in phone shape**, **two recordings per slide**, or **a tablet recording
  only where the layout differs**. Not chosen: the tablet is the main device.
- **Recorded upright** (firstmate's recommendation). Not chosen: the store uses it sideways.
- **Taglish or Tagalog text.** Not chosen.
- **A one-slide announcement first, or no first showcase yet.** Not chosen.
- **Everyone sees a hidden feature's showcase after the update**, or **no showcase for a
  hidden feature**. Not chosen: people would be shown a screen they cannot open.
- **A literal GIF** (256 colours, several MB for 7 sideways-tablet clips) and **an MP4 in a
  `<video>`** (WebView autoplay rules, a black first frame). Not chosen, as above.

## Consequences

- Only the latest showcase is ever on a device: one switched on to "Show everything" only
  after a newer showcase replaced this one never sees this one.
- An account seen on a device is remembered per account id; the key holds one id per
  account, so a new showcase needs a new id or no one is shown it.
- A clip is a picture of the app as it was recorded: when a showcased screen changes, the
  clip goes stale until it is recorded again. The script makes that one command.
- The on-device (Appium) helpers close the popup wherever they sign an account in or
  switch to one (`closeWhatsNew` in `e2e/appium/helpers/auth.js`), so no existing test
  meets it.
