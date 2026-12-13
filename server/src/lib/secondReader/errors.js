// The one error an adapter throws: no reading, of one of our kinds (index.js NO_READING).
// `usage` and `model` ride along when the reader answered and still cost tokens.
// `detail` is why, as the reader's API put it — { status, type, message, request_id,
// error_code, stop_reason }, any of them — kept on the call's row (migration 064) and
// logged in one line. Never the photo, a reading, a key or a header.
class ReaderError extends Error {
  constructor(kind, { usage = null, model = null, detail = null } = {}) {
    super(`No reading: ${kind}`);
    this.name = 'ReaderError';
    this.kind = kind;
    this.usage = usage;
    this.model = model;
    this.detail = detail;
  }
}

module.exports = { ReaderError };
