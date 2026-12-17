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
// Piece 1 proved the path with Settings' test print (2026-12-17, the spare printer, Chrome
// on Windows over Bluetooth). Piece 5 prints receipts and lists this way too
// (usePrintReceipt.js, usePrintList.js). Every outcome comes back as one of four plain
// answers and none is swallowed: the screen says which, in one short line.

export const SERIAL_UNSUPPORTED = 'unsupported';
export const SERIAL_NOT_PICKED = 'not-picked';
export const SERIAL_SENT = 'sent';
export const SERIAL_FAILED = 'failed';
export const SERIAL_CHOSEN = 'chosen';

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

// The ports this site may already use, without asking (the browser remembers a port the
// person allowed). The chosen printer is the last one: choosePrinter() forgets the rest.
export async function rememberedPrinter({ serial = browserSerial() } = {}) {
  if (!serial || typeof serial.getPorts !== 'function') return null;
  try {
    const ports = await serial.getPorts();
    return ports.length ? ports[ports.length - 1] : null;
  } catch {
    return null;
  }
}

// What kind of port a remembered printer is, for Settings: Bluetooth or cable.
export function printerKind(port) {
  const info = typeof port?.getInfo === 'function' ? port.getInfo() : {};
  if (info?.bluetoothServiceClassId != null) return 'Bluetooth';
  if (info?.usbVendorId != null) return 'USB';
  return '';
}

// Opens the browser's chooser. Must be called from a click.
async function pickPort(serial) {
  try {
    // No filters: the chooser lists every serial port, Bluetooth SPP ones included
    // (the SPP service is allowed without being named).
    const port = await serial.requestPort();
    return port ? { port } : { result: { status: SERIAL_NOT_PICKED } };
  } catch (err) {
    // The chooser was closed with nothing picked.
    if (err?.name === 'NotFoundError') return { result: { status: SERIAL_NOT_PICKED } };
    return { result: { status: SERIAL_FAILED, message: describeSerialError(err) } };
  }
}

/**
 * Settings' Choose / Change printer: the browser's chooser, then every other remembered
 * port is forgotten, so the pick is the one a print goes to. Must be called from a click.
 * Answers { status: 'chosen', port } or one of the statuses above. Never throws.
 */
export async function choosePrinter({ serial = browserSerial() } = {}) {
  if (!serial || typeof serial.requestPort !== 'function') {
    return { status: SERIAL_UNSUPPORTED };
  }
  const picked = await pickPort(serial);
  if (picked.result) return picked.result;
  if (typeof serial.getPorts === 'function') {
    try {
      for (const other of await serial.getPorts()) {
        if (other !== picked.port && typeof other.forget === 'function') await other.forget();
      }
    } catch {
      // A port that would not be forgotten only means the pick may not be the last one.
    }
  }
  return { status: SERIAL_CHOSEN, port: picked.port };
}

/**
 * Sends `bytes` to the printer `copies` times in one opening of the port, then closes it:
 * the printer takes one connection at a time, and the tablets use it too. The remembered
 * printer is used with no chooser; with none, the chooser opens (so this must be called
 * from a click) and the print follows the pick.
 *
 * Answers { status } with one of the four statuses above, and `message` (the browser's
 * own error) when it failed. Never throws.
 *
 * `serial` stands in for navigator.serial in tests.
 */
export async function sendToSerialPrinter(bytes, { serial = browserSerial(), copies = 1 } = {}) {
  if (!serial || typeof serial.requestPort !== 'function') {
    return { status: SERIAL_UNSUPPORTED };
  }

  let port = await rememberedPrinter({ serial });
  if (!port) {
    const picked = await pickPort(serial);
    if (picked.result) return picked.result;
    port = picked.port;
  }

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
      for (let i = 0; i < copies; i++) await writer.write(bytes);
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
    // the next print would find it busy.
    if (!failure) failure = err;
  }

  if (failure) return { status: SERIAL_FAILED, message: describeSerialError(failure) };
  return { status: SERIAL_SENT };
}

// What the screen says for each answer, in one short line. A failure's own words from
// the browser go to the console, not the screen.
export function serialResultText(result) {
  switch (result?.status) {
    case SERIAL_UNSUPPORTED:
      return 'This browser cannot print. Use Chrome or Edge.';
    case SERIAL_NOT_PICKED:
      return 'No printer chosen. Nothing printed.';
    case SERIAL_SENT:
      return 'Sent to the printer.';
    case SERIAL_FAILED:
      return 'Printer not answering. Nothing printed.';
    default:
      return '';
  }
}

// Logs a failure's own words from the browser, for whoever looks into it.
export function logSerialFailure(result) {
  if (result?.status === SERIAL_FAILED && typeof console !== 'undefined') {
    console.warn(`Printer: ${result.message || 'Unknown error'}`);
  }
}
