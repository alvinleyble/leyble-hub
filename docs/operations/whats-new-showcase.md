# Making the next "What's new" showcase

The app carries **one** showcase: the latest ([ADR 0025](../adr/0025-whats-new-showcase.md)).
Making a new one replaces the old one — its id, its slides and its clips. Nothing is kept
beside it.

## 1. Replace the showcase

Edit [`client/src/whatsNew/showcase.js`](../../client/src/whatsNew/showcase.js):

- **A new `id`** (e.g. `2027-02-customer-prices`). The id is what each account is
  remembered to have seen; keep the old id and nobody is shown the new showcase.
- **`isVisible`**: when the feature can be seen on this device. A feature everyone sees is
  `() => true`; one behind Settings' "Show everything" is
  `({ showEverything }) => Boolean(showEverything)`.
- **`slides`**: up to 8, each `{ clip, description, text }`, importing its clip from
  `./clips/`. `text` is plain short English, at most two sentences, naming buttons exactly
  as the app labels them. `description` says what the clip shows, for screen readers.
  Fewer, clearer slides beat eight thin ones.

## 2. Record the clips

Rewrite the scenes in [`client/scripts/whats-new/record.mjs`](../../client/scripts/whats-new/record.mjs)
for the new feature — each scene ends in `rec.finish('<n>-<name>.webp')`, named as
`showcase.js` imports it — then run it:

```bash
cd client
systemd-run --user --scope -q -p MemoryMax=3000M -p MemorySwapMax=0 \
  timeout 600 node scripts/whats-new/record.mjs --frames /tmp/whats-new-frames
```

It starts the app's own Vite server, drives it in Chrome (`/usr/bin/google-chrome`) at
1280 × 800 — the tablet held sideways — and writes one looping animated WebP per slide.
Only once every clip is made does it delete **all** the old clips in
`client/src/whatsNew/clips/` and put the new ones there. `--frames` keeps the frames, to
look through; without it they are thrown away. `--only <clip>` writes just that one clip
and keeps every other clip as it is; `--only 8-the-ar-tab.webp` also skips the paper scenes
before it, since the Dashboard's AR tab needs none. It needs ffmpeg built with libwebp.

What the script gives you:

- **Made-up data only.** Every request goes to the made-up server in
  [`mockApi.mjs`](../../client/scripts/whats-new/mockApi.mjs) inside the browser: no
  database, no backend, never staging or production. Add the routes the new feature needs
  there, with invented names, numbers and amounts. Papers come from
  `client/test/fixtures/syntheticPapers.mjs`, read by the stand-in reader, and the second
  reading is the stand-in's answer put through the server's own `toSivReading`.
- **No real photo of a paper, customer or amount**, ever. A real product price list is the
  one exception the owner allows.
- **Android-only parts** (the camera, the gallery picker, the fingerprint) are left out or
  shown as a still: "Choose photos" hands the made-up papers straight back.
- **The popup never covers the recording:** the device starts with the new showcase
  already seen.
- **Arrows, boxes and words** come from [`annotate.mjs`](../../client/scripts/whats-new/annotate.mjs):
  `rec.draw([{ box: selector, label: 'Tap here', side: 'below' }], ms)`, and `rec.tap(selector)`
  draws a ring where the finger lands before tapping. Words are 52 px type (at least 44 px
  tall, readable at 360 wide on a phone); keep labels to a few words.

## 3. Check it

```bash
cd client && npm test
```

`test/whats-new-showcase.test.mjs` fails the build when the showcase breaks a limit: more
than one showcase or a clip it does not use, more than 8 slides, a slide without a clip,
description or text, more than two sentences, a clip that is not an animated WebP
1280 × 800, or more than 5 MB in all. Then look at the clips themselves (open the `.webp`
files in Chrome), and take the design standard's four screenshots of the popup.

## 4. Ship it

A showcase reaches the store with the build that carries it; the staging app shows it
exactly as production does, so it is first seen on staging. Each person sees it once on
each device, the first time its feature is visible there, and can see it again from
**Settings → About → tap "Version X · build N"**.
