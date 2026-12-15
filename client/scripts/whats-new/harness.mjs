// The browser side of the "What's new" recording (ADR 0025): starts the app's own Vite
// dev server, opens it in Chrome at 1280 × 800 (a tablet held sideways), answers every
// API request from the made-up server in mockApi.mjs, and puts the stand-in text reader
// in place of the Android one. Nothing here ships in the app.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { createMockServer, USER } from './mockApi.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CLIENT_ROOT = path.resolve(here, '../..');

export const WIDTH = 1280;
export const HEIGHT = 800;

// The showcase's id, read from its source (the module itself imports the clips, which
// only Vite can load).
export const SHOWCASE_ID = readFileSync(path.join(CLIENT_ROOT, 'src/whatsNew/showcase.js'), 'utf8')
  .match(/\bid:\s*'([^']+)'/)[1];

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * What this device holds before the app starts: signed in (as the made-up account), its
 * first-time download done, "Show everything" on, and this showcase already seen so the
 * popup never covers what is being recorded.
 */
export function deviceState({ showEverything = true, seen = true, extra = {} } = {}) {
  return {
    'v25.session': JSON.stringify(USER),
    'cached_user': JSON.stringify(USER),
    'v25.lastIdentity': JSON.stringify(USER),
    'v25.sync.state': JSON.stringify({
      setup_complete: true, orders_backfill_complete: true, last_sync_completed_at: Date.now(),
      reference_watermarks: {},
    }),
    'v25.station': JSON.stringify({ device_key: 'made-up-device', registered_at: '2026-12-01T00:00:00.000Z' }),
    'v25.deviceLetters': JSON.stringify({ [USER.id]: { person: 7, letter: 'A', seller_name: USER.full_name, allocated_at: '2026-12-01T00:00:00.000Z' } }),
    'v25.showEverything': showEverything ? 'on' : 'off',
    ...(seen ? { 'v25.whatsNew.seen': JSON.stringify({ [USER.id]: SHOWCASE_ID }) } : {}),
    ...extra,
  };
}

/**
 * Starts Vite and Chrome. `answers`: [[photo source text, stand-in answer]] for the
 * second reader. Returns { page, close, unknown } — `unknown` lists requests the made-up
 * server had no route for.
 */
export async function startHarness({ answers = [], storage = deviceState(), viewport = { width: WIDTH, height: HEIGHT }, port = 5199 } = {}) {
  const vite = await createServer({
    root: CLIENT_ROOT,
    configFile: path.join(CLIENT_ROOT, 'vite.config.js'),
    logLevel: 'error',
    server: { port, strictPort: false, host: '127.0.0.1' },
    // The app imports the showcase's clips; while a new showcase is being recorded they
    // may not exist yet. A missing one reads as an empty address, never an error.
    plugins: [{
      name: 'whats-new-missing-clip',
      enforce: 'pre',
      async resolveId(source, importer) {
        if (!importer || !/\/whatsNew\//.test(importer) || !/^\.\/clips\/.+\.webp$/.test(source)) return null;
        return existsSync(path.resolve(path.dirname(importer), source)) ? null : `\0missing-clip:${source}`;
      },
      load(id) { return id.startsWith('\0missing-clip:') ? 'export default "";' : null; },
    }],
  });
  await vite.listen();
  const url = vite.resolvedUrls.local[0].replace(/\/$/, '');

  const unknown = [];
  const byHash = new Map(answers.map(([src, answer]) => [sha(Buffer.from(src)), answer]));
  const handle = createMockServer({ answers: byHash, log: (line) => unknown.push(line) });

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--hide-scrollbars', '--font-render-hinting=none'] });
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: false });
  await context.addInitScript((pairs) => {
    if (sessionStorage.getItem('__seeded')) return;
    for (const [k, v] of pairs) localStorage.setItem(k, v);
    sessionStorage.setItem('__seeded', '1');
  }, Object.entries(storage));
  await context.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const apiPath = u.pathname.replace(/^\/api\/v1/, '');
    let body = null;
    const raw = req.postDataBuffer();
    // A photo upload is answered by its bytes' hash; the bytes are kept too, for the
    // device that opens its set from "To enter" to download.
    if (raw && apiPath === '/incoming/photos') body = sha(raw);
    else if (raw) { try { body = JSON.parse(raw.toString('utf8')); } catch { body = null; } }
    const out = handle({ method: req.method(), path: apiPath, query: u.searchParams, body, raw: apiPath === '/incoming/photos' ? raw : null });
    if (out?.__binary) {
      await route.fulfill({ status: 200, contentType: out.contentType, body: out.__binary });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(out ?? null) });
  });

  const page = await context.newPage();
  page.on('pageerror', (err) => unknown.push(`pageerror: ${err.message}`));
  return {
    url, page, context, unknown,
    async close() { await browser.close(); await vite.close(); },
  };
}

/**
 * Puts the stand-in reader in place of the Android one, in the running app's own module
 * (Vite serves one instance per URL, so this is the module the app imports). `papers`:
 * [{ name, src, read }] — `src` the paper's SVG text, `read` what a perfect reader returns.
 */
export async function useStandInReader(page, papers, { readMs = 250 } = {}) {
  await page.evaluate(async ({ list, readMs }) => {
    const mod = await import('/src/pages/incoming/photo/textReader.js');
    const reads = {};
    const queue = [];
    for (const p of list) {
      const photoPath = `/data/files/photos/${p.name}.jpg`;
      reads[photoPath] = p.read;
      queue.push({ id: p.name, path: photoPath, url: `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(p.src)))}`, thumbUrl: null, w: p.read.w, h: p.read.h });
    }
    window.__photosToPick = queue;
    // Every paper this recording has handed out, by its SVG text: a photo downloaded from
    // "To enter" comes back as the bytes that were sent, and is that same paper again.
    window.__papersBySrc = { ...(window.__papersBySrc || {}) };
    for (const [i, p] of list.entries()) window.__papersBySrc[p.src] = queue[i];
    window.__reads = { ...(window.__reads || {}), ...reads };
    mod.__setTextReader({
      takePhoto: async () => ({ photo: window.__photosToPick.shift() }),
      pickPhotos: async () => { const out = window.__photosToPick; window.__photosToPick = []; return { photos: out }; },
      savePhoto: async ({ data }) => {
        const text = decodeURIComponent(escape(atob(data)));
        const photo = window.__papersBySrc[text];
        return photo ? { photo: { ...photo } } : {};
      },
      read: async ({ path }) => { await new Promise((r) => setTimeout(r, readMs)); return window.__reads[path]; },
      removePhoto: async () => {},
    });
  }, { list: papers, readMs });
}
