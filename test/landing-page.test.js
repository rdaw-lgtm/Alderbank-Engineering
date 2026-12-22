import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mountLandingPage, TEMPORARY_ERROR_COPY } from '../src/landing-page.js';

// A small DOM double for presentation contract tests, not browser acceptance.
class Element {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName;
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.className = '';
    this.disabled = false;
    this.ownText = '';
  }
  set textContent(value) { this.ownText = value; this.children = []; }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(' '); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.ownText = ''; this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  focus() { this.ownerDocument.activeElement = this; }
  click() { if (!this.disabled) this.listeners.click?.(); }
}

function fixture(request, timeoutMs = 1000) {
  const document = { createElement: (tag) => new Element(tag, document) };
  const container = document.createElement('main');
  const calls = { verified: 0, rejected: 0 };
  const app = mountLandingPage({
    container, request, timeoutMs,
    renderVerified(target) { calls.verified++; target.textContent = 'Continue'; },
    renderRejected(target) { calls.rejected++; target.textContent = 'Existing rejection'; },
  });
  return { app, container, calls, document };
}

function assertTemporary({ container, calls, document }) {
  assert.equal(calls.rejected, 0);
  assert.equal(calls.verified, 0);
  const panel = container.children[0];
  assert.equal(panel.className, 'landing-page-message landing-page-message--temporary');
  assert.equal(panel.attributes.role, 'status');
  assert.equal(panel.attributes['aria-live'], 'polite');
  assert.equal(container.attributes['aria-busy'], undefined);
  assert.equal(panel.children[0].attributes['aria-hidden'], 'true');
  assert.equal(panel.children[1].textContent, TEMPORARY_ERROR_COPY.title);
  assert.equal(document.activeElement, panel.children[1]);
  assert.match(container.textContent, /paused/);
  assert.match(container.textContent, /temporarily/);
  assert.match(container.textContent, /try again/i);
  assert.doesNotMatch(container.textContent, /reject|declin|saved|verified/i);
}

for (const outcome of ['timeout', 'unavailable', 'pending', 'unexpected']) {
  test(`${outcome} displays a recoverable pause, never rejection`, async () => {
    const view = fixture(async () => ({ outcome }));
    await view.app.ready;
    assertTemporary(view);
  });
}

for (const response of [null, undefined, {}, { status: 504 }, { status: 503 }]) {
  test(`invalid or unnormalised response ${JSON.stringify(response)} is not rejection`, async () => {
    const view = fixture(() => response);
    await view.app.ready;
    assertTemporary(view);
  });
}

for (const name of ['Error', 'TimeoutError', 'AbortError', 'TypeError']) {
  test(`${name} transport failure never reveals errors or a rejection`, async () => {
    const view = fixture(() => {
      const error = new Error('secret provider payload');
      error.name = name;
      throw error;
    });
    await view.app.ready;
    assertTemporary(view);
    assert.doesNotMatch(view.container.textContent, /secret|provider/);
  });
}

test('client deadline shows pause even when request ignores cancellation', async () => {
  let signal;
  let resolve;
  const view = fixture((options) => {
    signal = options.signal;
    return new Promise((done) => { resolve = done; });
  }, 5);
  await view.app.ready;
  assert.equal(signal.aborted, true);
  assertTemporary(view);
  resolve({ outcome: 'rejected' });
  await new Promise(setImmediate);
  assertTemporary(view);
});

test('only an explicit rejection uses the existing rejection renderer', async () => {
  const view = fixture(async () => ({ outcome: 'rejected' }));
  await view.app.ready;
  assert.equal(view.calls.rejected, 1);
  assert.equal(view.calls.verified, 0);
  assert.equal(view.container.textContent, 'Existing rejection');
});

test('verified response preserves the continuation path', async () => {
  const view = fixture(async () => ({ outcome: 'verified' }));
  await view.app.ready;
  assert.equal(view.calls.verified, 1);
  assert.equal(view.calls.rejected, 0);
});

test('retry button starts one fresh request and clears temporary messaging', async () => {
  let requests = 0;
  const view = fixture(async () => ({ outcome: ++requests === 1 ? 'timeout' : 'verified' }));
  await view.app.ready;
  const retry = view.container.children[0].children[3];
  retry.click();
  retry.click();
  assert.equal(view.container.attributes['aria-busy'], 'true');
  await new Promise(setImmediate);
  assert.equal(requests, 2);
  assert.equal(view.container.textContent, 'Continue');
  assert.equal(view.calls.rejected, 0);
});

test('new request cancels old work and ignores a stale rejection', async () => {
  let resolveOld;
  let oldSignal;
  let requests = 0;
  const view = fixture(({ signal }) => {
    if (++requests > 1) return { outcome: 'verified' };
    oldSignal = signal;
    return new Promise((resolve) => { resolveOld = resolve; });
  });
  await Promise.resolve();
  await view.app.retry();
  await view.app.ready;
  assert.equal(oldSignal.aborted, true);
  resolveOld({ outcome: 'rejected' });
  await new Promise(setImmediate);
  assert.equal(view.calls.rejected, 0);
  assert.equal(view.container.textContent, 'Continue');
});

test('disposing settles pending work and prevents rendering or further requests', async () => {
  let signal;
  const view = fixture((options) => {
    signal = options.signal;
    return new Promise(() => {});
  });
  await Promise.resolve();
  view.app.dispose();
  await view.app.ready;
  await view.app.retry();
  assert.equal(signal.aborted, true);
  assert.equal(view.container.attributes['aria-busy'], undefined);
  assert.deepEqual(view.calls, { verified: 0, rejected: 0 });
});

test('asynchronous transport rejection displays only temporary copy', async () => {
  const view = fixture(async () => { throw new Error('private payload'); });
  await view.app.ready;
  assertTemporary(view);
});

test('deadline wins when an abort handler rejects the request', async () => {
  const view = fixture(({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }), 5);
  await view.app.ready;
  assertTemporary(view);
});

test('immediate disposal does not start the request', async () => {
  let requests = 0;
  const view = fixture(() => { requests++; return { outcome: 'rejected' }; });
  view.app.dispose();
  await view.app.ready;
  assert.equal(requests, 0);
  assert.deepEqual(view.calls, { verified: 0, rejected: 0 });
});

test('host must explicitly configure a valid deadline', () => {
  for (const timeout of [undefined, 0, -1, NaN, Infinity, 1.5, 2 ** 31]) {
    assert.throws(() => fixture(() => {}, timeout === undefined ? null : timeout), RangeError);
  }
});
