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
// explicitly.

const Anthropic = require('@anthropic-ai/sdk');
const { ReaderError } = require('./errors');

const DEFAULT_MODEL = 'claude-opus-5-5';
const TIMEOUT_MS = 90_000;
// The model's published price (US dollars per million tokens), the spending guard's
// default when no price setting is given. Change both if SECOND_READER_MODEL changes.
const prices = { input: 4, output: 20 };

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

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
  const mediaType = IMAGE_TYPES.has(mimeType) ? mimeType : 'image/jpeg';
  let res;
  try {
    res = await sdk().messages.create({
      model,
      max_tokens: 16000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: Buffer.from(bytes).toString('base64') } },
          { type: 'text', text: instruction },
        ],
      }],
    });
  } catch (err) {
    throw new ReaderError(kindOf(err), { model });
  }
  const usage = usageOf(res);
  if (res?.stop_reason !== 'end_turn') throw new ReaderError('unusable', { usage, model });
  const textBlock = (res.content || []).find((b) => b.type === 'text');
  let answer;
  try {
    answer = JSON.parse(textBlock?.text ?? '');
  } catch {
    throw new ReaderError('unusable', { usage, model });
  }
  return { answer, usage, model };
}

module.exports = { name: 'claude', configured, read, prices, kindOf, DEFAULT_MODEL, __setClient };
