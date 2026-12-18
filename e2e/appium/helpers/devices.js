// Which devices a test may drive. Several suites switch a device's Wi-Fi and mobile data
// off, push photos to it or fill it with invented data, so they only ever run on an
// emulator named outright — never a default, never a phone in someone's pocket. Any
// emulator will do: which serials a machine's test emulators get depends on what else is
// booted there, so the tests no longer name them.

const EMULATOR = /^emulator-\d+$/;

function check(name, serial, { emulatorOnly }) {
  if (!serial) throw new Error(`Set ${name} to the device to run on.`);
  if (emulatorOnly && !EMULATOR.test(serial)) {
    throw new Error(`${name} must be a dedicated test emulator (emulator-NNNN), not ${JSON.stringify(serial)}.`);
  }
  return serial;
}

/** The one device a single-device test runs on: DEVICE_UDID, an emulator. */
export function testDevice({ emulatorOnly = true } = {}) {
  return check('DEVICE_UDID', process.env.DEVICE_UDID, { emulatorOnly });
}

/**
 * The two devices of a two-device test: DEVICE_A_UDID and DEVICE_B_UDID, any two, never
 * the same one twice. Device A takes the first account and the first turn (the phone in
 * the truckload and product-code-clash runs), device B the second.
 * `emulatorOnly: false` lets a test that touches nothing but the app (concurrency) run on
 * real devices as well.
 */
export function twoTestDevices({ emulatorOnly = true } = {}) {
  const a = check('DEVICE_A_UDID', process.env.DEVICE_A_UDID, { emulatorOnly });
  const b = check('DEVICE_B_UDID', process.env.DEVICE_B_UDID, { emulatorOnly });
  if (a === b) throw new Error(`DEVICE_A_UDID and DEVICE_B_UDID must be two different devices (both are ${a}).`);
  return [a, b];
}
