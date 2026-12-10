import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, PythonFileSystem, PythonStatTranslator } from '@poe-code/safe-fs/core';
const fs = createMemoryFuseFileSystem();
await mkdirFusePath(fs, '/work');
await writeFuseFile(fs, '/work/data', new TextEncoder().encode('abc'));
const shared = new SharedArrayBuffer(65536);
const control = new Int32Array(shared, 0, 2);
const bytes = new Uint8Array(shared, 8);
const controller = new AbortController();
let enteredRead = false;
let backendCancelled = false;
let closed = 0;
const service = new PythonFileSystem(new Proxy(fs, {
  get(target, key) {
    if (key === 'read') return async (_ino, _fh, _offset, _size, options) => {
      enteredRead = true;
      await new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => { backendCancelled = true; reject(options.signal.reason); }, { once: true });
        setTimeout(() => controller.abort(new Error('cancel blocked canonical read')), 5);
      });
    };
    if (key === 'release') return async (...args) => { await target.release(...args); closed++; };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
}), { cwd: '/work', signal: controller.signal });
const metadata = new PythonStatTranslator();
const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { shared, script: "open('/work/data', 'rb').read()" } });
const finished = new Promise((resolve, reject) => {
  worker.on('error', reject);
  worker.on('message', message => {
    if (message.type === 'error') reject(new Error(message.message));
    if (message.op === 'done') resolve(message);
  });
});
worker.on('message', async ({ op, args }) => {
  if (!op || op === 'done') return;
  let result; let status = 1;
  try {
    if (op === 'stdout' || op === 'stderr') result = args[0].length;
    else if (op === 'stdin') result = [];
    else {
      result = await service.dispatch({ op, args });
      if (['stat', 'lstat', 'fstat'].includes(op)) result = metadata.translate(result);
      if (result instanceof Uint8Array) result = Array.from(result);
    }
  } catch (error) { result = { code: 'EIO', message: error.message }; status = 2; }
  const payload = new TextEncoder().encode(JSON.stringify(result ?? null));
  bytes.set(payload); Atomics.store(control, 1, payload.length); Atomics.store(control, 0, status); Atomics.notify(control, 0);
});
try {
  const deadline = setTimeout(() => { controller.abort(); worker.terminate(); }, 10000);
  deadline.unref();
  assert.notEqual((await finished).exitCode, 0);
  assert(enteredRead); assert(backendCancelled);
} finally {
  await worker.terminate();
  await service.close();
}
assert.equal(closed, 1);
console.log(JSON.stringify({ blockedReadCancelled: true, retainedHandlesClosed: closed, parentEventLoopLive: true }));
