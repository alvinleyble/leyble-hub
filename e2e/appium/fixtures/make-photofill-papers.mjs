// Renders the synthetic truckload papers (client/test/fixtures/syntheticPapers.mjs) as
// JPEG "photos" for the photo-fill device test and its screenshots. Every number on
// them is invented; real papers never go into the repository or onto a test device
// from here.
//
//   node fixtures/make-photofill-papers.mjs <out-dir> [n]
//
// `n` (0–99999) varies the numbers so a run can enter the truck again on the same
// database. Writes, at 1800 × 2600 px (2600 × 1800 sideways):
//   clean/   a whole truck: the load manifest, SIV A over two pages (page 1 photographed
//            sideways), SIV B, and SIV B photographed a second time
//   refuse/  a page that is no paper (no photo is refused for its size)
//   marks/   awkward papers for the review's marks: a number spoiled by a pen mark,
//            a Total that does not add up, an SIV of another truck, page 2 of a
//            two-page SIV on its own
//   dump/    several trucks' SIVs at once, one truck with no date printed (below)
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  devicePaperDays, makeTruck, manifestPage, notAPaper, paperSvg, sivPages, printedDate,
} from '../../../client/test/fixtures/syntheticPapers.mjs';

const [outDir, nArg] = process.argv.slice(2);
if (!outDir) throw new Error('usage: node fixtures/make-photofill-papers.mjs <out-dir> [n]');
const n = Number(nArg ?? Math.floor(Math.random() * 99999));
// Printed days worked out from today (syntheticPapers.mjs devicePaperDays): after the day
// stock starts moving, and never old enough to be archived.
const days = devicePaperDays();
const truck = makeTruck(n, { printed: printedDate(days.main) });

async function jpeg(file, paper, opts = {}) {
  const out = path.join(outDir, file);
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, await sharp(Buffer.from(paperSvg(paper, opts)), { density: 72 }).jpeg({ quality: 90 }).toBuffer());
  return out;
}

const [a1, a2] = sivPages(truck.sivA);
const [b] = sivPages(truck.sivB);
const files = [
  await jpeg('clean/1-manifest.jpg', manifestPage(truck.manifest)),
  await jpeg('clean/2-siv-a-page2.jpg', a2),
  await jpeg('clean/3-siv-b.jpg', b),
  await jpeg('clean/4-siv-a-page1-sideways.jpg', a1, { turn: 90 }),
  await jpeg('clean/5-siv-b-again.jpg', b),
  await jpeg('refuse/2-not-a-paper.jpg', notAPaper()),
  await jpeg('marks/1-siv-b-pen-mark.jpg', b, { penOver: ['cases:900104'] }),
  await jpeg('marks/2-siv-total-differs.jpg', sivPages({ ...truck.sivB, delivery_no: truck.sivB.delivery_no.replace(/02$/, '03'), printed: { total: 999999 } })[0]),
  await jpeg('marks/3-siv-other-truck.jpg', sivPages(truck.sivOther)[0]),
  await jpeg('marks/4-siv-a-page2-alone.jpg', a2),
  await jpeg('marks/5-manifest.jpg', manifestPage(truck.manifest)),
];
// dump/  three trucks' SIVs photographed in one go: two of one truck, one each of two
//        more, each truck's SIVs printed on its own day (days.dumpA, days.dumpB) — and the
//        third truck's SIV with no date printed at all, so nobody can date that truck.
const k = String(n).padStart(5, '0');
const dump = [
  { ...truck.sivB, delivery_no: `80${k}11`, order_no: `47${k}`, load_no: `58${k}`, date: printedDate(days.dumpA) },
  { ...truck.sivB, delivery_no: `80${k}12`, order_no: `48${k}`, load_no: `58${k}`, date: printedDate(days.dumpA) },
  { ...truck.sivB, delivery_no: `80${k}21`, order_no: `49${k}`, load_no: `59${k}`, date: printedDate(days.dumpB) },
  { ...truck.sivB, delivery_no: `80${k}31`, order_no: `43${k}`, load_no: `54${k}`, date: '' },
];
for (const [i, spec] of dump.entries()) files.push(await jpeg(`dump/${i + 1}-siv.jpg`, sivPages(spec)[0]));
console.log(JSON.stringify({
  n,
  days,
  shipment_no: truck.manifest.shipment_no,
  delivery_nos: [truck.sivA.delivery_no, truck.sivB.delivery_no],
  dump,
  files,
}));
