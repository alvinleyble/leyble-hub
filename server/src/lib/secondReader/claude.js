// The second reader, answered by Claude (Anthropic's Messages API, @anthropic-ai/sdk).
// The only file that knows which company reads the photo.
//
//   ANTHROPIC_API_KEY     the key: read here from the server's environment and nowhere
//                         else, never sent to a device, never logged
//   SECOND_READER_MODEL   default claude-opus-5-5
//
// The photo is sent once, at the size it arrived, as an image block beside the
// instruction; the answer is held to our JSON schema by structured outputs
// (output_config.format). Thinking cannot be turned off on this model; effort is set
// explicitly, to high: the reader is asked to settle a cut-off or unclear value from the
// rest of the page (instructions.js), which is reasoning, not copying. A reading that
// runs out of max_tokens is kept as no reading, with stop_reason 'max_tokens' in its
// detail (second_reader_calls.detail), so a limit too small shows. The image's media type is read from its bytes, never from its name or the
// device's Content-Type: the API refuses a block whose declared type is not what the
// bytes are. A photo the API would refuse anyway (not JPEG/PNG/GIF/WebP, or over its
// per-image size) is not sent.
//
// When there is no reading, why is kept (ReaderError.detail): the API's status, error
// type, message and request id, or the stop reason. Never the key, the photo, the
// reading or a header.

const Anthropic = require('@anthropic-ai/sdk');
const { ReaderError } = require('./errors');

const DEFAULT_MODEL = 'claude-opus-5-5';
const TIMEOUT_MS = 90_000;
// The model's published price (US dollars per million tokens), the spending guard's
// default when no price setting is given. Change both if SECOND_READER_MODEL changes.
const prices = { input: 4, output: 20 };

// The API's limit on one image: 10 MB once base64-encoded (Vision, "Image size limits").
// A photo the server keeps may be up to 10 MB before encoding (lib/paperPhotos.js).
const MAX_IMAGE_BASE64_BYTES = 10 * 1024 * 1024;
const MESSAGE_MAX = 500;

/** The image type its first bytes say it is, of the four the API takes; else null. */
function imageTypeOf(bytes) {
  const b = Buffer.from(bytes || []);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** A message cut to a sane length, with anything shaped like a key taken out. */
function safeMessage(m) {
  if (m === null || m === undefined) return null;
  const t = String(typeof m === 'string' ? m : JSON.stringify(m))
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[key]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return null;
  return t.length > MESSAGE_MAX ? `${t.slice(0, MESSAGE_MAX - 1)}…` : t;
}

/** Why an SDK error happened, as the API said it: nothing from the request, no header. */
function detailOf(err) {
  const pick = (v) => (v === null || v === undefined || v === '' ? undefined : v);
  const d = {
    status: pick(Number.isFinite(Number(err?.status)) ? Number(err.status) : null),
    type: pick(err instanceof Anthropic.APIError ? err.type : null) ?? pick(err?.name),
    message: pick(safeMessage(err instanceof Anthropic.APIError ? err.apiMessage ?? err.message : err?.message)),
    request_id: pick(typeof err?.requestID === 'string' ? err.requestID.slice(0, 100) : null),
    error_code: pick(typeof err?.errorCode === 'string' ? err.errorCode.slice(0, 100) : null),
  };
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined));
}

const configured = (env = process.env) => Boolean(String(env.ANTHROPIC_API_KEY || '').trim());
const modelOf = (env = process.env) => String(env.SECOND_READER_MODEL || '').trim() || DEFAULT_MODEL;

let client = null;
let clientKey = null;
/** Tests only: a stand-in for the SDK client ({ messages: { create } }). */
let fakeClient = null;
function __setClient(fake) { fakeClient = fake; }

function sdk() {
  if (fakeClient) return fakeClient;
  const key = String(process.env.ANTHROPIC_API_KEY || '').trim();
  if (!client || clientKey !== key) {
    client = new Anthropic({ apiKey: key, timeout: TIMEOUT_MS, maxRetries: 1 });
    clientKey = key;
  }
  return client;
}

const usageOf = (res) => ({
  input_tokens: Number(res?.usage?.input_tokens || 0)
    + Number(res?.usage?.cache_creation_input_tokens || 0)
    + Number(res?.usage?.cache_read_input_tokens || 0),
  output_tokens: Number(res?.usage?.output_tokens || 0),
});

/** Which of our kinds an SDK error is. */
function kindOf(err) {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return 'key_refused';
  if (err?.status === 402) return 'key_refused';
  if (err instanceof Anthropic.APIConnectionError) return 'unreachable'; // includes its own timeout
  if (err instanceof Anthropic.RateLimitError) return 'unreachable';
  if (err instanceof Anthropic.APIError && Number(err.status) >= 500) return 'unreachable'; // 5xx, 529 overloaded
  if (err instanceof Anthropic.APIError) return 'unusable'; // the request itself was refused (400, 413, …)
  return 'unreachable';
}

async function read({ bytes, mimeType, instruction, schema }) {
  const model = modelOf();
  const mediaType = imageTypeOf(bytes);
  if (!mediaType) {
    throw new ReaderError('unusable', {
      model,
      detail: { message: safeMessage(`Not sent: the photo is not a JPEG, PNG, GIF or WebP (it came as ${mimeType || 'no type'}).`) },
    });
  }
  const data = Buffer.from(bytes).toString('base64');
  if (data.length > MAX_IMAGE_BASE64_BYTES) {
    throw new ReaderError('unusable', {
      model,
      detail: { message: `Not sent: the photo is ${data.length} bytes once encoded, over the API's ${MAX_IMAGE_BASE64_BYTES}-byte limit for one image.` },
    });
  }
  let res;
  try {
    res = await sdk().messages.create({
      model,
      max_tokens: 16000,
      output_config: { effort: 'high', format: { type: 'json_schema', schema } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data } },
          { type: 'text', text: instruction },
        ],
      }],
    });
  } catch (err) {
    throw new ReaderError(kindOf(err), { model, detail: detailOf(err) });
  }
  const usage = usageOf(res);
  if (res?.stop_reason !== 'end_turn') {
    const category = res?.stop_details?.category;
    throw new ReaderError('unusable', {
      usage,
      model,
      detail: {
        stop_reason: safeMessage(res?.stop_reason) || 'none',
        ...(typeof category === 'string' ? { message: safeMessage(`Refusal category: ${category}`) } : {}),
        ...(typeof res?._request_id === 'string' ? { request_id: res._request_id.slice(0, 100) } : {}),
      },
    });
  }
  const textBlock = (res.content || []).find((b) => b.type === 'text');
  let answer;
  try {
    answer = JSON.parse(textBlock?.text ?? '');
  } catch {
    throw new ReaderError('unusable', {
      usage, model, detail: { stop_reason: 'end_turn', message: 'The answer was not JSON.' },
    });
  }
  return { answer, usage, model };
}

module.exports = {
  name: 'claude', configured, read, prices, kindOf, detailOf, imageTypeOf, safeMessage,
  DEFAULT_MODEL, MAX_IMAGE_BASE64_BYTES, __setClient,
};
