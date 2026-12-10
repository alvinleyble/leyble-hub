import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from './render.mjs';
import {
  getAppInfo, getAppBuild, getAppVersion, setMockNativeGetInfo, setMockAppInfo,
  APP_INFO_TIMEOUT_MS,
} from '../src/version/appVersion.js';
import AppInfoGate from '../src/components/version/AppInfoGate.jsx';
import VersionGate from '../src/components/version/VersionGate.jsx';
import { api } from '../src/api/client.js';

// getAppInfo() is what AppInfoGate waits on before anything else mounts. Capacitor can
// drop the first native answer after a page reload (ionic-team/capacitor#8616), and an
// unbounded wait on it was a spinner that never ended. These pin the bound: one real
// re-ask after APP_INFO_TIMEOUT_MS, then the cached / default values.

const TRUE_INFO = { version: '1.5.0', build: '21', id: 'com.leyble.hub' };

// A fake native side. `answers[i]` decides ask i (0-based): 'answer' resolves at once,
// 'silent' never settles on its own (held for a late answer), 'reject' rejects. Asks
// past the end of the list answer.
function fakeNative(answers) {
  const asks = [];
  const fn = () => {
    const mode = answers[asks.length] || 'answer';
    let resolve;
    const p = new Promise((res, rej) => {
      resolve = res;
      if (mode === 'answer') res({ ...TRUE_INFO });
      if (mode === 'reject') rej(new Error('plugin failed'));
    });
    asks.push({ mode, answerLate: () => resolve({ ...TRUE_INFO }) });
    return p;
  };
  return { fn, asks };
}

async function flush() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function track(promise) {
  const state = { settled: false, value: undefined };
  promise.then((v) => { state.settled = true; state.value = v; });
  return state;
}

let warnings;
let originalWarn;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  warnings = [];
  originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(' ')); };
});

afterEach(() => {
  console.warn = originalWarn;
  mock.timers.reset();
  setMockNativeGetInfo(null);
  setMockAppInfo(null);
});

describe('getAppInfo time limit and retry', () => {
  it('uses the limit the PR justifies (about two seconds)', () => {
    assert.equal(APP_INFO_TIMEOUT_MS, 2000);
  });

  it('answered in time: settles with the true values, no second ask, no delay, no warning', async () => {
    const native = fakeNative(['answer']);
    setMockNativeGetInfo(native.fn);

    const result = track(getAppInfo());
    await flush(); // no timer advanced at all

    assert.equal(result.settled, true, 'must settle without waiting on the time limit');
    assert.deepEqual(result.value, TRUE_INFO);
    assert.equal(native.asks.length, 1, 'no second ask when the first answers');
    assert.equal(warnings.length, 0);

    // Nothing left pending: running the clock on changes nothing.
    mock.timers.tick(APP_INFO_TIMEOUT_MS * 3);
    await flush();
    assert.equal(native.asks.length, 1);
    assert.equal(warnings.length, 0);
  });

  it('first ask silent, second answered: a fresh second request, true values cached, one warning', async () => {
    const native = fakeNative(['silent', 'answer']);
    setMockNativeGetInfo(native.fn);

    const result = track(getAppInfo());
    await flush();
    assert.equal(result.settled, false);
    assert.equal(native.asks.length, 1);

    mock.timers.tick(APP_INFO_TIMEOUT_MS - 1);
    await flush();
    assert.equal(result.settled, false, 'still inside the limit');
    assert.equal(native.asks.length, 1);

    mock.timers.tick(1);
    await flush();
    assert.equal(native.asks.length, 2, 'the retry is a real second request to the native side');
    assert.equal(result.settled, true);
    assert.deepEqual(result.value, TRUE_INFO);
    assert.equal(getAppBuild(), '21');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no answer within 2000 ms \(ask 1 of 2\)/);
  });

  it('both asks silent: settles with the defaults after two limits, warnings logged', async () => {
    const native = fakeNative(['silent', 'silent']);
    setMockNativeGetInfo(native.fn);

    const result = track(getAppInfo());
    mock.timers.tick(APP_INFO_TIMEOUT_MS);
    await flush();
    assert.equal(result.settled, false);
    assert.equal(native.asks.length, 2);

    mock.timers.tick(APP_INFO_TIMEOUT_MS);
    await flush();
    assert.equal(result.settled, true, 'getAppInfo must always settle');
    assert.deepEqual(result.value, { version: '1.2.1', build: '4', id: 'com.leyble.hub' });
    assert.equal(native.asks.length, 2, 'never more than two asks');
    assert.equal(warnings.length, 3);
    assert.match(warnings[0], /ask 1 of 2/);
    assert.match(warnings[1], /ask 2 of 2/);
    assert.match(warnings[2], /never answered; using cached or default app info/);
  });

  it('a late answer after the limit still lands in the cache', async () => {
    const native = fakeNative(['silent', 'silent']);
    setMockNativeGetInfo(native.fn);

    const result = track(getAppInfo());
    mock.timers.tick(APP_INFO_TIMEOUT_MS);
    await flush();
    mock.timers.tick(APP_INFO_TIMEOUT_MS);
    await flush();
    assert.equal(result.settled, true);
    assert.equal(getAppBuild(), '4', 'defaults while nothing has answered');

    native.asks[0].answerLate();
    await flush();
    assert.equal(getAppBuild(), '21', 'the late first answer updates what later requests send');
    assert.equal(getAppVersion(), '1.5.0');
  });

  it('a rejected call behaves as before: settles at once with cached/default values, no retry, no warning', async () => {
    const native = fakeNative(['reject']);
    setMockNativeGetInfo(native.fn);

    const result = track(getAppInfo());
    await flush();
    assert.equal(result.settled, true);
    assert.deepEqual(result.value, { version: '1.2.1', build: '4', id: 'com.leyble.hub' });
    assert.equal(native.asks.length, 1);
    assert.equal(warnings.length, 0);
  });
});

describe('AppInfoGate with a silent first ask', () => {
  it('mounts its children once the second ask answers, and nothing before', async () => {
    const native = fakeNative(['silent', 'answer']);
    setMockNativeGetInfo(native.fn);
    let effectFireCount = 0;
    let buildSeenByFirstEffect = null;

    function Probe() {
      React.useEffect(() => {
        effectFireCount += 1;
        buildSeenByFirstEffect = getAppBuild(); // what the first API request would carry
      }, []);
      return React.createElement('div', { id: 'probe' }, 'mounted');
    }

    const screen = render(React.createElement(AppInfoGate, null, React.createElement(Probe)));
    await React.act(async () => { await flush(); });
    assert.equal(effectFireCount, 0);
    assert.equal(screen.all('#probe').length, 0);

    await React.act(async () => { mock.timers.tick(APP_INFO_TIMEOUT_MS - 1); await flush(); });
    assert.equal(screen.all('#probe').length, 0, 'still waiting inside the limit');

    await React.act(async () => { mock.timers.tick(1); await flush(); });
    assert.equal(effectFireCount, 1);
    assert.equal(screen.all('#probe').length, 1);
    assert.equal(buildSeenByFirstEffect, '21', 'the first request carries the true build');
    screen.unmount();
  });
});

describe('both asks silent: a wrong "update required" block clears', () => {
  let originalApiGet;
  beforeEach(() => { originalApiGet = api.get; });
  afterEach(() => { api.get = originalApiGet; });

  it('clears on VersionGate\'s next confirmed check once the native side answers', async () => {
    // Asks 1 and 2 (AppInfoGate) are lost; asks 3 and 4 (VersionGate's launch check,
    // which asks twice too) are lost as well, the worst case; the native side answers
    // from ask 5 on.
    const native = fakeNative(['silent', 'silent', 'silent', 'silent']);
    setMockNativeGetInfo(native.fn);
    api.get = async (path) => (path === '/version' ? { min_version: '21' } : {});

    let firstRequestBuild = null;
    // Stands where AuthProvider stands in App.jsx: the parent of VersionGate, so its
    // effect (the /auth/me request) runs after VersionGate's listener is attached.
    function FakeAuthProvider({ children }) {
      React.useEffect(() => { firstRequestBuild = getAppBuild(); }, []);
      return children;
    }

    const screen = render(
      React.createElement(AppInfoGate, null,
        React.createElement(FakeAuthProvider, null,
          React.createElement(VersionGate, null,
            React.createElement('div', { id: 'child-app' }, 'Normal App Content')))),
    );

    // Both of AppInfoGate's asks run out: the app mounts with the defaults.
    await React.act(async () => { mock.timers.tick(APP_INFO_TIMEOUT_MS); await flush(); });
    await React.act(async () => { mock.timers.tick(APP_INFO_TIMEOUT_MS); await flush(); });
    assert.equal(firstRequestBuild, '4', 'the first request carries the default build');
    assert.match(screen.text(), /Normal App Content/);

    // The server answers that request 426, which latches the block.
    await React.act(async () => {
      window.dispatchEvent(new window.CustomEvent('leyble:update-required', { detail: { min_version: '21' } }));
      await flush();
    });
    assert.match(screen.text(), /Update Required/i);
    assert.equal(screen.all('#child-app').length, 0);

    // VersionGate's launch check (asks 3 and 4) is silent too and settles on the defaults,
    // which really are below the minimum, so the block stands for now.
    await React.act(async () => { mock.timers.tick(APP_INFO_TIMEOUT_MS); await flush(); });
    await React.act(async () => { mock.timers.tick(APP_INFO_TIMEOUT_MS); await flush(); });
    assert.match(screen.text(), /Update Required/i);
    assert.equal(native.asks.length, 4);

    // The person returns to the app (foreground / focus): VersionGate asks again, the
    // native side answers, and the confirmed check clears the wrong block.
    await React.act(async () => {
      window.dispatchEvent(new window.Event('focus'));
      await flush();
    });
    assert.match(screen.text(), /Normal App Content/, 'the confirmed check must clear the wrong block');
    assert.equal(screen.all('#child-app').length, 1);
    assert.equal(getAppBuild(), '21', 'later requests carry the true build');
    screen.unmount();
  });
});
