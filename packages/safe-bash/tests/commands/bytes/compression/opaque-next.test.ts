import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { run, wrap, deferred } from './helpers.js';
import { createMemoryFuseFileSystem } from '../../../../src/fs/memory/index.js';

for (const late of ['rejection', 'result'] as const) test(`file cancellation drains admitted native read ${late} before release`, async () => {
  const memory = createMemoryFuseFileSystem();
  const original = Uint8Array.of(65, 10);
  await writeFuseFile(memory, '/input', original);
  const controller = new AbortController(), entered = deferred(), rawRead = deferred<Uint8Array>();
  let closes = 0, settled = false;
  const fs = wrap(memory, {
    async read() { entered.resolve(); return rawRead.promise; },
    async release(...args) { closes++; await memory.release(...args); },
  });
  const pending = run('gzip', ['input'], undefined, { fs, signal: controller.signal }).then(value => ({ value }), reason => ({ reason }));
  void pending.then(() => { settled = true; });
  await entered.promise;
  controller.abort(false);
  await setImmediate();
  assert.equal(settled, false); assert.equal(closes, 0);
  if (late === 'rejection') rawRead.reject(new Error('late native read rejection')); else rawRead.resolve(original);
  assert.deepEqual(await pending, { reason: false });
  assert.equal(closes, 1);
  assert.deepEqual(await readFuseFile(memory, '/input'), original);
  assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => Buffer.from(entry.name).toString()), ['input']);
});
