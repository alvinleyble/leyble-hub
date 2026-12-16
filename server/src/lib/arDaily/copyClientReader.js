// The daily reading reads the AR's pages with the app's own page reader — the very code
// the phone runs inside the AR's page — and makes of its answer what the phone makes of
// it. One reader, not two: the server cannot count on client/ being deployed beside it,
// so it runs a COPY of those two client files, made by this script and never edited by
// hand. server/test/ar-daily-reading.test.js makes the copy again in memory and fails the
// moment it differs from the files below, so the copy can never drift from the reader.
//
//   node server/src/lib/arDaily/copyClientReader.js        writes the copies
//
// The copy only turns `export function x` / `export const x` into CommonJS; the bodies
// are byte for byte the client's, so `readPartnerKonnectPage.toString()` — the script
// evaluated in the page — is identical on both sides.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const COPIES = [
  {
    from: 'client/src/pages/incoming/partnerkonnect/pageReader.js',
    to: 'server/src/lib/arDaily/client-copy/pageReader.js',
  },
  {
    from: 'client/src/utils/partnerKonnect.js',
    to: 'server/src/lib/arDaily/client-copy/partnerKonnect.js',
  },
];

const header = (from) => `// GENERATED from ${from} by server/src/lib/arDaily/copyClientReader.js.
// Do not edit: change the client file and run that script. A test fails when they differ.
`;

function toCommonJs(source, from) {
  const names = [];
  const body = source.replace(
    /^export (async function|function|const|let|class) ([A-Za-z0-9_$]+)/gm,
    (m, keyword, name) => { names.push(name); return `${keyword} ${name}`; }
  );
  if (/^\s*(import|export)\b/m.test(body)) {
    throw new Error(`${from} has an import or an export the copy cannot carry`);
  }
  return `${header(from)}${body}\nmodule.exports = { ${names.join(', ')} };\n`;
}

/** Each copy as it should read now: [{ to, text }]. */
function expectedCopies(root = ROOT) {
  return COPIES.map(({ from, to }) => ({
    to,
    text: toCommonJs(fs.readFileSync(path.join(root, from), 'utf8'), from),
  }));
}

function writeCopies(root = ROOT) {
  for (const { to, text } of expectedCopies(root)) {
    fs.mkdirSync(path.dirname(path.join(root, to)), { recursive: true });
    fs.writeFileSync(path.join(root, to), text);
  }
}

if (require.main === module) {
  writeCopies();
  process.stdout.write(`wrote ${COPIES.map((c) => c.to).join(', ')}\n`);
}

module.exports = { COPIES, ROOT, toCommonJs, expectedCopies, writeCopies };
