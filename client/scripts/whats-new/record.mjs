#!/usr/bin/env node
// Records the "What's new" showcase clips (ADR 0025; how-to in
// docs/operations/whats-new-showcase.md).
//
//   cd client && node scripts/whats-new/record.mjs            # remake every clip
//   cd client && node scripts/whats-new/record.mjs --frames /tmp/frames   # keep frames
//   cd client && node scripts/whats-new/record.mjs --only 8-the-ar-tab.webp  # one clip, the rest kept
//
// Drives the real app in Chrome at 1280 × 800 (the tablet held sideways), against the
// made-up server in mockApi.mjs and the stand-in text reader, draws the arrows, boxes and
// words (annotate.mjs), and writes one looping animated WebP per slide into
// client/src/whatsNew/clips/. The camera and the gallery picker exist only in the
// Android app, so they are left out: "Choose photos" hands the made-up papers straight
// back. Needs Chrome at /usr/bin/google-chrome and ffmpeg built with libwebp.
//
// Every paper is the synthetic truck of client/test/fixtures/syntheticPapers.mjs, every
// second reading is the stand-in's answer for it: no real paper, number or amount.
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { startHarness, useStandInReader, CLIENT_ROOT } from './harness.mjs';
import { annotate, clearAnnotations } from './annotate.mjs';
import { TRUCK, sivPages, manifestPage, paperRead, paperSvg } from '../../test/fixtures/syntheticPapers.mjs';
import { sivAnswers, manifestAnswer } from '../../../e2e/appium/fixtures/second-reader-answers.mjs';

const CLIPS_DIR = path.join(CLIENT_ROOT, 'src/whatsNew/clips');
// Written here first, and moved over the old clips only once every clip is made.
const NEW_CLIPS_DIR = path.join(os.tmpdir(), `whats-new-clips-${process.pid}`);
const argFrames = process.argv.indexOf('--frames');
const argOnly = process.argv.indexOf('--only');
const ONLY = argOnly > 0 ? process.argv[argOnly + 1] : null;
const FRAMES_DIR = argFrames > 0 ? process.argv[argFrames + 1] : path.join(os.tmpdir(), `whats-new-frames-${process.pid}`);

// ── The made-up papers ───────────────────────────────────────────────────────

function paperSet(prefix, list) {
  const papers = [];
  const answers = [];
  for (const { name, paper, answer } of list) {
    const src = paperSvg(paper);
    papers.push({ name: `${prefix}-${name}`, src, read: paperRead(paper) });
    if (answer) answers.push([src, answer]);
  }
  return { papers, answers };
}

// The truck: its load manifest and two SIVs. On the first SIV's RETURNS box someone wrote
// one case of cola back as BO and two empty 8oz shells — what "Returns suggested" reads.
const sivA = sivAnswers(TRUCK.sivA, (pages) => {
  pages[pages.length - 1].returns = [
    { article_no: null, description: 'Cola 8oz', full: '1', empties: null, reason: 'BO' },
    { article_no: null, description: '8oz shell', full: null, empties: '2', reason: null },
  ];
  return pages;
});
const sivB = sivAnswers(TRUCK.sivB);
const truck = paperSet('truck', [
  { name: 'manifest', paper: manifestPage(TRUCK.manifest), answer: manifestAnswer(TRUCK.manifest) },
  ...sivPages(TRUCK.sivA).map((paper, i) => ({ name: `a${i}`, paper, answer: sivA[i] })),
  ...sivPages(TRUCK.sivB).map((paper, i) => ({ name: `b${i}`, paper, answer: sivB[i] })),
]);
// A later SIV, on another truck, left for later.
const later = paperSet('later', sivPages(TRUCK.sivOther).map((paper, i) => ({ name: `o${i}`, paper, answer: sivAnswers(TRUCK.sivOther)[i] })));

// ── Recording ────────────────────────────────────────────────────────────────

function recorder(page) {
  let frames = [];
  let n = 0;
  return {
    /** Holds what is on screen now for `ms`. */
    async hold(ms) {
      const file = path.join(FRAMES_DIR, `f${String(n += 1).padStart(4, '0')}.png`);
      await page.screenshot({ path: file });
      frames.push({ file, ms });
    },
    /** A ring where the finger lands, then the tap itself. */
    async tap(selector, { ms = 700, before = [] } = {}) {
      await annotate(page, [...before, { tap: selector }]);
      await this.hold(ms);
      await clearAnnotations(page);
      await page.click(selector);
    },
    async draw(items, ms) {
      await annotate(page, items);
      await this.hold(ms);
      await clearAnnotations(page);
    },
    /** Writes the frames held so far as one looping clip, and starts the next one. */
    finish(name) {
      const list = ['ffconcat version 1.0'];
      for (const f of frames) list.push(`file '${f.file}'`, `duration ${(f.ms / 1000).toFixed(3)}`);
      list.push(`file '${frames[frames.length - 1].file}'`);
      const listFile = path.join(FRAMES_DIR, `${name}.txt`);
      writeFileSync(listFile, `${list.join('\n')}\n`);
      const out = path.join(NEW_CLIPS_DIR, name);
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
        '-fps_mode', 'vfr', '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '70', '-compression_level', '6',
        '-loop', '0', out]);
      console.log(`${name}: ${frames.length} frames, ${(statSync(out).size / 1024).toFixed(0)} KB`);
      frames = [];
    },
  };
}

// The photo screen scrolls inside itself: bring an element into its view.
async function scrollTo(page, selector, block = 'start') {
  await page.evaluate(({ selector, block }) => document.querySelector(selector)?.scrollIntoView({ block, behavior: 'instant' }), { selector, block });
  await page.waitForTimeout(150);
}

/** Waits until an element reads exactly `text`. */
async function waitForText(page, selector, text, timeout = 30000) {
  await page.waitForFunction(({ selector, text }) => document.querySelector(selector)?.textContent.trim() === text, { selector, text }, { timeout });
}

async function main() {
  rmSync(FRAMES_DIR, { recursive: true, force: true });
  mkdirSync(FRAMES_DIR, { recursive: true });
  rmSync(NEW_CLIPS_DIR, { recursive: true, force: true });
  mkdirSync(NEW_CLIPS_DIR, { recursive: true });

  const h = await startHarness({ answers: [...truck.answers, ...later.answers] });
  const { page } = h;
  const rec = recorder(page);
  try {
    // With --only 8-the-ar-tab.webp, slides 1–7 are skipped and their clips kept.
    if (ONLY !== '8-the-ar-tab.webp') {
      await page.goto(`${h.url}/incoming`);
      await page.waitForSelector('[data-testid="new-siv"]');
      await useStandInReader(page, truck.papers, { readMs: 900 });
      await page.waitForTimeout(300);

      // 1 — + New SIV, then Camera or Gallery, then Done: the photos go to To enter, and
      // Open there reads them.
      await rec.hold(1200);
      await rec.draw([{ box: '[data-testid="new-siv"]', label: 'Tap here', side: 'below', gap: 120 }], 1600);
      await rec.tap('[data-testid="new-siv"]');
      await page.waitForSelector('[data-testid="new-siv-menu"]');
      await rec.hold(500);
      await rec.draw([{ box: '[data-testid="new-siv-camera"]', label: 'Take photos', side: 'left', gap: 90 }], 1300);
      await rec.draw([{ box: '[data-testid="new-siv-gallery"]', label: 'Or choose them', side: 'left', gap: 90 }], 1300);
      await rec.tap('[data-testid="new-siv-gallery"]');
      await page.waitForSelector('[data-testid="phototake-photos"]');
      await rec.hold(700);
      await waitForText(page, '[data-testid="phototake-status"]', 'Sent to To enter.');
      await page.waitForTimeout(300);
      await rec.tap('[data-testid="phototake-done"]', { before: [{ box: '[data-testid="phototake-done"]', label: 'Then Done', side: 'left', gap: 90 }], ms: 1400 });
      await waitForText(page, '[data-testid="incoming-to-enter"]', 'To enter (1)');
      await page.waitForTimeout(300);
      await rec.draw([{ box: '[data-testid="incoming-to-enter"]', label: 'They wait here', side: 'right', gap: 90 }], 1800);
      await rec.tap('[data-testid="incoming-to-enter"]');
      await page.waitForSelector('[data-testid="toenter-open"]');
      await page.waitForTimeout(800);
      await rec.hold(700);
      await rec.tap('[data-testid="toenter-open"]', { before: [{ box: '[data-testid="toenter-open"]', label: 'Open, on any device', side: 'right', gap: 90 }], ms: 1600 });
      await page.waitForSelector('[data-testid="photofill-page"]', { timeout: 30000 });
      for (let i = 0; i < 4; i += 1) { await page.waitForTimeout(250); await rec.hold(450); }
      await page.waitForSelector('[data-testid="photofill-picked-ready"]', { timeout: 30000 });
      await page.waitForTimeout(600);
      await rec.hold(1500);
      rec.finish('1-add-papers.webp');

      // 2 — What was picked: the summary over the photos.
      await rec.hold(800);
      await rec.draw([{ box: '[data-testid="photofill-picked"]', label: 'What the app found', side: 'below', gap: 300, dx: 120 }], 2600);
      await rec.draw([{ box: '[data-testid="photofill-page"]', label: 'Set aside, not entered', side: 'below', gap: 210, dx: 260 }], 2600);
      rec.finish('2-what-was-picked.webp');

      // 3 — One card per SIV.
      await scrollTo(page, '[data-testid="review-siv"]');
      await rec.hold(900);
      await rec.draw([{ box: '[data-testid="review-paper-status"]', label: 'Clean', side: 'left', gap: 90 }], 2200);
      await rec.draw([{ box: '[data-testid="review-delivery-no"]', label: 'Its Delivery No', side: 'right', gap: 90 }], 2200);
      await rec.draw([{ box: '[data-testid="review-siv-toggle"]', label: 'Every value, to check', side: 'below', gap: 70, dx: 320 }], 2200);
      rec.finish('3-one-card-per-siv.webp');

      // 4 — Returns suggested from the handwritten box.
      await scrollTo(page, '[data-testid="suggested-returns"]', 'center');
      await rec.hold(900);
      await rec.draw([{ box: '[data-testid="suggested-returns"]', label: 'Read from the RETURNS box', side: 'above', gap: 40 }], 2600);
      await rec.tap('[data-testid="suggested-returns-use"]', { before: [{ box: '[data-testid="suggested-returns-use"]', label: 'Tap to use them', side: 'right', gap: 90 }] });
      await page.waitForTimeout(500);
      await scrollTo(page, '[data-testid="returns-section"]', 'start');
      await rec.hold(900);
      await rec.draw([{ box: '[data-testid="returns-section"]', label: 'Now in Returns', side: 'left', gap: -620 }], 2400);
      rec.finish('4-returns-suggested.webp');

      // 5 — What the AR should ask.
      await scrollTo(page, '[data-testid="amount-to-pay"]', 'center');
      await rec.hold(900);
      await rec.draw([{ box: '[data-testid="amount-result"]', label: 'Compare with the AR', side: 'above', gap: 40, dx: -200 }], 2800);
      await rec.draw([{ box: '[data-testid="amount-due"]', label: 'Due date', side: 'above', gap: 40, dx: 200 }], 2200);
      rec.finish('5-what-the-ar-should-ask.webp');

      // 6 — Confirm, and the one product question.
      await rec.draw([{ box: '[data-testid="photofill-confirm"]', label: 'Tap Confirm', side: 'left', gap: 90 }], 1800);
      await rec.tap('[data-testid="photofill-confirm"]');
      await page.waitForSelector('[data-testid="siv-match-question"]');
      await page.waitForTimeout(400);
      await rec.hold(900);
      const pick = (await page.$('[data-testid="siv-match-suggested"]')) ? '[data-testid="siv-match-suggested"]' : '[data-testid="siv-match-candidate"]';
      await rec.draw([{ box: pick, label: 'The likely product', side: 'left', gap: 90 }], 2200);
      await rec.tap(pick);
      await page.waitForTimeout(200);
      await rec.tap('[data-testid="siv-match-remember"]', { before: [{ box: '[data-testid="siv-match-remember"]', label: 'Remembered', side: 'right', gap: 90 }], ms: 1400 });
      await page.waitForSelector('[data-testid="photofill-result"]', { timeout: 30000 });
      await page.waitForTimeout(500);
      await rec.hold(900);
      await rec.draw([{ box: '[data-testid="photofill-result"] > div', label: 'Entered, stock is up', side: 'right', gap: 60 }], 2800);
      rec.finish('6-confirm.webp');

      // 7 — Finish later: another SIV's photos, taken as on slide 1 (not recorded again),
      // opened from To enter and closed before Confirm; they wait in To enter, Open here.
      await page.click('[data-testid="photofill-done"]');
      await page.waitForSelector('[data-testid="toenter-empty"]');
      await page.getByRole('button', { name: 'Incoming Supplies' }).click();
      await page.waitForSelector('[data-testid="new-siv"]');
      await useStandInReader(page, later.papers, { readMs: 400 });
      await page.click('[data-testid="new-siv"]');
      await page.waitForSelector('[data-testid="new-siv-gallery"]');
      await page.click('[data-testid="new-siv-gallery"]');
      await waitForText(page, '[data-testid="phototake-status"]', 'Sent to To enter.');
      await page.click('[data-testid="phototake-done"]');
      await waitForText(page, '[data-testid="incoming-to-enter"]', 'To enter (1)');
      await page.click('[data-testid="incoming-to-enter"]');
      await page.waitForSelector('[data-testid="toenter-open"]');
      await page.waitForTimeout(800);
      await rec.hold(900);
      await rec.tap('[data-testid="toenter-open"]');
      await page.waitForSelector('[data-testid="photofill-picked-ready"]', { timeout: 30000 });
      await page.waitForTimeout(600);
      await rec.hold(1200);
      await rec.tap('[data-testid="photofill-close"]', { before: [{ box: '[data-testid="photofill-close"]', label: 'Not now? Close it', side: 'left', gap: 90 }], ms: 1600 });
      await waitForText(page, '[data-testid="toenter-set-status"]', 'Open here');
      await page.waitForTimeout(600);
      await rec.hold(800);
      await rec.draw([{ box: '[data-testid="toenter-set"]', label: 'Waiting in To enter', side: 'right', gap: 90 }], 2200);
      await rec.draw([{ box: '[data-testid="toenter-open"]', label: 'Pick up where you left off', side: 'below', gap: 90 }], 3000);
      rec.finish('7-finish-later.webp');
    }

    // 8 — The Dashboard's AR tab: what the AR asks, what to pay by the week's last
    // banking day, a bill gone late, and billed and paid by week.
    await page.goto(`${h.url}/dashboard`);
    await page.waitForSelector('[data-testid="dashboard-tab-ar"]');
    await page.waitForTimeout(600);
    await rec.hold(900);
    await rec.draw([{ box: '[data-testid="dashboard-tab-ar"]', label: 'Tap AR', side: 'below', gap: 90 }], 1800);
    await rec.tap('[data-testid="dashboard-tab-ar"]');
    await page.waitForSelector('[data-testid="dashboard-ar"]');
    await page.waitForTimeout(500);
    await rec.hold(900);
    await rec.draw([{ box: '[data-testid="dashboard-ar-owed"]', label: 'What the AR asks', side: 'below', gap: 70 }], 2400);
    await rec.draw([{ box: '[data-testid="dashboard-ar-week"]', label: 'Pay this by that day', side: 'below', gap: 70 }], 2600);
    await rec.draw([{ box: '[data-testid="dashboard-ar-past-due"]', label: 'A bill gone late', side: 'below', gap: 90 }], 2400);
    await scrollTo(page, '[data-testid="dashboard-ar-weeks"]', 'start');
    await rec.hold(800);
    await rec.draw([{ box: '[data-testid="dashboard-ar-weeks"] > div:nth-child(2)', label: 'Billed and paid, each week', side: 'above', gap: 30 }], 2800);
    rec.finish('8-the-ar-tab.webp');
  } finally {
    if (h.unknown.length) console.log(`Requests the made-up server had no answer for:\n  ${h.unknown.join('\n  ')}`);
    await h.close();
    if (argFrames < 0) rmSync(FRAMES_DIR, { recursive: true, force: true });
  }
  // Only the latest showcase is kept (ADR 0025 decision 2): the old clips go, all of them
  // (with --only, just the one clip is replaced).
  mkdirSync(CLIPS_DIR, { recursive: true });
  if (!ONLY) for (const f of readdirSync(CLIPS_DIR)) rmSync(path.join(CLIPS_DIR, f));
  for (const f of readdirSync(NEW_CLIPS_DIR)) {
    if (ONLY && f !== ONLY) continue;
    writeFileSync(path.join(CLIPS_DIR, f), readFileSync(path.join(NEW_CLIPS_DIR, f)));
  }
  rmSync(NEW_CLIPS_DIR, { recursive: true, force: true });
  const total = readdirSync(CLIPS_DIR).reduce((n, f) => n + statSync(path.join(CLIPS_DIR, f)).size, 0);
  console.log(`Showcase: ${(total / 1024 / 1024).toFixed(2)} MB in ${CLIPS_DIR}`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
