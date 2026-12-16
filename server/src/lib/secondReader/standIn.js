// A stand-in second reader, for tests and device runs only: never in production
// (index.js refuses it there). It reads nothing. It answers from a JSON file of made-up
// answers keyed by the photo's SHA-256, so a device run can show agreement, a difference
// the sums settle and one they cannot — on an SIV page or a load manifest page — with no
// real reader called.
//
//   SECOND_READER=stand-in
//   SECOND_READER_STAND_IN_FILE   path to { "<sha256>": <answer> | { "fail": "<kind>" } }
//
// An answer is what a real reader returns: the schema's fields, every value as text —
// SIV_SCHEMA's for an SIV page, MANIFEST_SCHEMA's for a load manifest page (index.js).
// A photo the file does not name gets 'unusable'. Each answer costs a made-up 1000 input
// and 500 output tokens, so the spending guard can be seen working.

const crypto = require('crypto');
const fs = require('fs');
const { ReaderError } = require('./errors');

const MODEL = 'stand-in';
const prices = { input: 4, output: 20 };
const usage = { input_tokens: 1000, output_tokens: 500 };

const configured = (env = process.env) => env.NODE_ENV !== 'production';

function answers() {
  const file = process.env.SECOND_READER_STAND_IN_FILE;
  if (!file) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

async function read({ bytes }) {
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const a = answers()[sha];
  if (!a) throw new ReaderError('unusable', { usage, model: MODEL });
  if (a.fail) throw new ReaderError(a.fail, { usage: a.fail === 'unusable' ? usage : null, model: MODEL });
  if (a.delay_ms) await new Promise((r) => setTimeout(r, Math.min(Number(a.delay_ms) || 0, 30_000)));
  return { answer: a.answer || a, usage, model: MODEL };
}

module.exports = { name: 'stand-in', configured, read, prices };
