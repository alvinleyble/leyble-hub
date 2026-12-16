// The website's way to the store's receipt printer (ADR 0027): the browser's serial
// port access (Web Serial) to the printer's Bluetooth serial port.
//
// The printer is an 80mm thermal one that the tablets reach over Bluetooth serial (SPP)
// through PrinterPlugin.java. On a Windows computer, Chrome and Edge list a paired SPP
// device in their serial port chooser — as its own Bluetooth entry since Chrome 117, or as
// the "Standard Serial over Bluetooth link" COM port Windows makes for it — and can write
// raw bytes to it. Firefox and Safari have no Web Serial at all.
//   https://developer.chrome.com/docs/capabilities/serial
//   https://developer.chrome.com/blog/serial-over-bluetooth
//
// Piece 1 only proves the path with Settings' test print; whether receipts print this way
// is decided by that result. So every outcome comes back as one of four plain answers and
// none is swallowed: the screen says which.

export const SERIAL_UNSUPPORTED = 'unsupported';
export const SERIAL_NOT_PICKED = 'not-picked';
export const SERIAL_SENT = 'sent';
export const SERIAL_FAILED = 'failed';

// A Bluetooth serial port ignores the speed (it is emulated), and a cabled printer is
// most often set to this one.
const BAUD_RATE = 9600;

function browserSerial() {
  return typeof navigator !== 'undefined' ? navigator.serial : undefined;
}

// The error as the browser gave it: its name and its own words.
export function describeSerialError(err) {
  if (!err) return 'Unknown error';
  const name = typeof err.name === 'string' && err.name !== 'Error' ? err.name : '';
  const message = typeof err.message === 'string' ? err.message.trim() : String(err);
  if (name && message) return `${name}: ${message}`;
  return name || message || 'Unknown error';
}

/**
 * Asks the person to pick the printer's serial port, sends `bytes` to it and closes it.
 * Must be called from a click: the browser only opens its chooser on one.
 *
 * Answers { status } with one of the four statuses above, and `message` (the browser's
 * own error) when it failed. Never throws.
 *
 * `serial` stands in for navigator.serial in tests.
 */
export async function sendToSerialPrinter(bytes, { serial = browserSerial() } = {}) {
  if (!serial || typeof serial.requestPort !== 'function') {
    return { status: SERIAL_UNSUPPORTED };
  }

  let port;
  try {
    // No filters: the chooser lists every serial port, Bluetooth SPP ones included
    // (the SPP service is allowed without being named).
    port = await serial.requestPort();
  } catch (err) {
    // The chooser was closed with nothing picked.
    if (err?.name === 'NotFoundError') return { status: SERIAL_NOT_PICKED };
    return { status: SERIAL_FAILED, message: describeSerialError(err) };
  }
  if (!port) return { status: SERIAL_NOT_PICKED };

  try {
    await port.open({ baudRate: BAUD_RATE });
  } catch (err) {
    return { status: SERIAL_FAILED, message: describeSerialError(err) };
  }

  let failure = null;
  try {
    if (!port.writable) throw new Error('The port cannot be written to.');
    const writer = port.writable.getWriter();
    try {
      await writer.write(bytes);
      // Waits until every byte has left before the port is closed below.
      await writer.close();
    } finally {
      writer.releaseLock();
    }
  } catch (err) {
    failure = err;
  }

  try {
    await port.close();
  } catch (err) {
    // A port that would not close after the bytes went is still a failure to report:
    // the next test print would find it busy.
    if (!failure) failure = err;
  }

  if (failure) return { status: SERIAL_FAILED, message: describeSerialError(failure) };
  return { status: SERIAL_SENT };
}

// What the screen says for each answer, in short words.
export function serialResultText(result) {
  switch (result?.status) {
    case SERIAL_UNSUPPORTED:
      return 'This browser cannot reach the printer. Use Chrome or Edge on a computer.';
    case SERIAL_NOT_PICKED:
      return 'No printer picked. Nothing was sent.';
    case SERIAL_SENT:
      return 'Sent to the printer.';
    case SERIAL_FAILED:
      return `Not sent. The browser said: ${result.message || 'Unknown error'}`;
    default:
      return '';
  }
}
