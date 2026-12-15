import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  createRoomFetchCoordinator,
  isAbortError,
  mergeQueuedFetchOpts,
} from '../public/js/room-fetch-coordinator.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('coordinator: switching rooms aborts the stale room request immediately (no A+B serial wait)', async () => {
  const co = createRoomFetchCoordinator();
  const a = deferred();
  let aSignal = null;
  const slotA = co.run('A', (signal) => {
    aSignal = signal;
    signal.addEventListener('abort', () => a.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    return a.promise;
  });
  assert.equal(co.isInflight('A'), true);

  const aborted = co.abortOthers('B');
  assert.equal(aborted, 1);
  assert.equal(aSignal.aborted, true);
  assert.equal(co.isInflight('A'), false, 'aborted slot is released right away');

  const slotB = co.run('B', async () => 'B-data');
  assert.equal(await slotB.promise, 'B-data');
  await assert.rejects(slotA.promise, (err) => isAbortError(err));
});

test('coordinator: same-room calls are single-flight per room and queue merged options', async () => {
  const co = createRoomFetchCoordinator();
  const gate = deferred();
  const slot = co.run('A', () => gate.promise);
  assert.equal(co.queue('A', { silent: true, scrollBottom: false, markRead: null }), true);
  assert.equal(co.queue('A', { silent: false, scrollBottom: true, markRead: true }), true);
  assert.equal(co.queue('Z', { silent: true }), false, 'no slot for Z → caller must run');
  gate.resolve('ok');
  await slot.promise;
  const next = co.finish('A', slot.controller.signal);
  assert.deepEqual(next, { silent: false, scrollBottom: true, markRead: true });
  assert.equal(co.isInflight('A'), false);
  // Rooms are independent: B can run while A is in flight
  const g2 = deferred();
  co.run('A', () => g2.promise);
  const sB = co.run('B', async () => 1);
  assert.equal(co.isInflight('A') && co.isInflight('B'), true);
  await sB.promise;
  g2.resolve();
});

test('coordinator: finish() from an aborted/stale slot never clobbers a newer slot for the same room', async () => {
  const co = createRoomFetchCoordinator();
  const old = co.run('A', () => new Promise(() => {}));
  co.abortOthers('B');
  const fresh = co.run('A', () => new Promise(() => {}));
  co.queue('A', { silent: true });
  assert.equal(co.finish('A', old.controller.signal), null);
  assert.equal(co.isInflight('A'), true, 'fresh slot still registered');
  assert.deepEqual(co.finish('A', fresh.controller.signal), { silent: true, scrollBottom: false, markRead: null });
  co.abortAll();
  assert.equal(co.size(), 0);
});

test('mergeQueuedFetchOpts keeps legacy semantics (silent=AND, scrollBottom=OR, explicit markRead wins)', () => {
  assert.deepEqual(mergeQueuedFetchOpts(null, { silent: true }), { silent: true, scrollBottom: false, markRead: null });
  assert.deepEqual(
    mergeQueuedFetchOpts({ silent: true, scrollBottom: true, markRead: false }, { silent: true, scrollBottom: false, markRead: null }),
    { silent: true, scrollBottom: true, markRead: false }
  );
  assert.deepEqual(
    mergeQueuedFetchOpts({ silent: true, scrollBottom: false, markRead: false }, { silent: false, markRead: true }),
    { silent: false, scrollBottom: false, markRead: true }
  );
  assert.equal(isAbortError({ name: 'AbortError' }), true);
  assert.equal(isAbortError({ aborted: true }), true);
  assert.equal(isAbortError(new Error('boom')), false);
});

test('apiRequest forwards AbortSignal and surfaces AbortError (not a network toast)', async () => {
  const hadWindow = 'window' in globalThis;
  if (!hadWindow) globalThis.window = { dispatchEvent() {} };
  const realFetch = globalThis.fetch;
  let seenSignal = null;
  globalThis.fetch = (url, init) =>
    new Promise((resolve, reject) => {
      seenSignal = init.signal;
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
    });
  try {
    const { apiGet } = await import('../public/js/api.js');
    const ctrl = new AbortController();
    const p = apiGet('/api/x', { signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(p, (err) => err.name === 'AbortError' && err.aborted === true && err.status === 0);
    assert.equal(seenSignal, ctrl.signal);
  } finally {
    globalThis.fetch = realFetch;
    if (!hadWindow) delete globalThis.window;
  }
});

test('agent-chat.js fetchRoomMessages uses per-room coordinator, aborts on switch and guards catch by room', () => {
  const src = fs.readFileSync(path.resolve('public/js/views/agent-chat.js'), 'utf8');
  assert.ok(src.includes("from '../room-fetch-coordinator.js"), 'imports coordinator');
  assert.equal(/\bfetchingRoomMsgs\b/.test(src), false, 'global single-flight lock removed');
  const start = src.indexOf('async function fetchRoomMessages(');
  const end = src.indexOf('\n  }\n', start);
  const body = src.slice(start, end);
  assert.ok(body.includes('roomFetches.abortOthers(reqRoomId)'), 'stale rooms aborted on switch');
  assert.ok(body.includes('{ signal }'), 'signal forwarded to apiGet');
  assert.match(body, /catch \(err\) \{\s*if \(isAbortError\(err\) \|\| destroyed \|\| reqRoomId !== activeRoomId\) return;/, 'catch ignores aborted / foreign-room errors');
  assert.ok(src.includes('roomFetches.abortAll()'), 'aborted on view destroy');
});
