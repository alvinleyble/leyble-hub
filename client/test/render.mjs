// Minimal DOM test harness: jsdom + react-dom/client, no framework. Components under
// test are the real V2 POS ones, loaded through the esbuild JSX hook (jsx-hooks.mjs).
import { JSDOM } from 'jsdom';
import React from 'react';

// `url` matters: jsdom refuses localStorage on an opaque origin, and api/client.js
// reads it to pick the active profile.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });

globalThis.window   = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node     = dom.window.Node;
globalThis.Event    = dom.window.Event;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;
globalThis.MouseEvent    = dom.window.MouseEvent;
globalThis.PointerEvent = dom.window.PointerEvent;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// A failing assertion on an element (assert.equal(el, null)) has node's assert inspect
// it to depth 1000 with custom inspectors off — and through React's fiber keys that is
// the whole tree and the window, which grows without bound until the machine runs out
// of memory (it took the whole machine down twice). The comparing assertions are given
// an element's tag and test id in its place, before node ever sees it; a comparison of
// two elements still compares them as themselves.
const describeNode = (v) => {
  if (!(v instanceof dom.window.Node)) return v;
  const id = v.getAttribute?.('data-testid');
  return `<${String(v.nodeName).toLowerCase()}${id ? ` data-testid="${id}"` : ''}>`;
};
for (const name of ['node:assert', 'node:assert/strict']) {
  const assert = (await import(name)).default;
  for (const fn of ['equal', 'strictEqual', 'notEqual', 'notStrictEqual', 'deepEqual', 'deepStrictEqual', 'notDeepEqual', 'notDeepStrictEqual']) {
    const real = assert[fn];
    if (typeof real !== 'function' || real.__nodeSafe) continue;
    const safe = function nodeSafe(actual, expected, ...rest) {
      const a = actual instanceof dom.window.Node;
      const e = expected instanceof dom.window.Node;
      if (!a && !e) return real.call(this, actual, expected, ...rest);
      // Same element, or two different ones: decide on identity, report by description.
      const same = actual === expected;
      const wantsEqual = !fn.startsWith('not');
      if (same === wantsEqual) return undefined;
      const other = a && e && !same ? ' (another)' : '';
      return real.call(this, describeNode(actual), `${describeNode(expected)}${other}`, ...rest);
    };
    safe.__nodeSafe = true;
    assert[fn] = safe;
  }
}

import { MemoryRouter } from 'react-router-dom';

const { createRoot } = await import('react-dom/client');
const { act } = React;

export function render(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(React.createElement(MemoryRouter, null, element)); });
  return {
    container,
    text: () => container.textContent,
    unmount: () => act(() => { root.unmount(); }),
    all: (selector) => [...container.querySelectorAll(selector)],
    byLabel: (label) => container.querySelector(`[aria-label="${label}"]`),
    // The card / dialog buttons all fire on click; useHoldRepeat's pointerdown path is
    // exercised by the app and tested with pointerDown/pointerUp.
    click: (el) => act(() => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }),
    press: (key) => act(() => {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
    }),
    pointerDown: (el, opts = {}) => act(() => {
      el.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...opts }));
    }),
    pointerMove: (el, opts = {}) => act(() => {
      el.dispatchEvent(new dom.window.PointerEvent('pointermove', { bubbles: true, cancelable: true, ...opts }));
    }),
    pointerUp: (el, opts = {}) => act(() => {
      el.dispatchEvent(new dom.window.PointerEvent('pointerup', { bubbles: true, cancelable: true, ...opts }));
    }),
    pointerCancel: (el, opts = {}) => act(() => {
      el.dispatchEvent(new dom.window.PointerEvent('pointercancel', { bubbles: true, cancelable: true, ...opts }));
    }),
    pointerLeave: (el) => act(() => {
      el.dispatchEvent(new dom.window.PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body }));
    }),
  };
}

export { React, act };
