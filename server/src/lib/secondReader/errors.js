// The one error an adapter throws: no reading, of one of our kinds (index.js NO_READING).
// `usage` and `model` ride along when the reader answered and still cost tokens.
class ReaderError extends Error {
  constructor(kind, { usage = null, model = null } = {}) {
    super(`No reading: ${kind}`);
    this.name = 'ReaderError';
    this.kind = kind;
    this.usage = usage;
    this.model = model;
  }
}

module.exports = { ReaderError };
