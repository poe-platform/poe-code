import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMediaWorker } from '../dist/platform.node.js';

const source = `async function createMedia(options) {
  await Promise.resolve();
  const { parentPort, workerData, threadId } = require('node:worker_threads');
  globalThis.invocations = (globalThis.invocations ?? 0) + 1;
  const memory = new Uint8Array(options.wasmMemory.buffer);
  parentPort.postMessage({ threadId, invocations: globalThis.invocations,
    initialByte: memory[0], cached: !!workerData.mediaWorkerCachedData?.byteLength,
    argument: workerData.args[0] });
  memory[0] = 99;
  await new Promise(() => {});
}`;
const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));

async function invoke(runtime: { source: string }, argument: string): Promise<any> {
  let terminate: (() => Promise<void>) | undefined;
  try {
    return await new Promise((resolve, reject) => {
      terminate = createMediaWorker(runtime, { module, source: runtime.source, threaded: false,
        shared: new SharedArrayBuffer(65552), args: [argument], command: 'tool',
        cwd: '/', env: {}, memoryBytes: 32 * 1024 * 1024 }, resolve, reject);
    });
  } finally { await terminate?.(); }
}

test('compiled bootstrap is reused without sharing workers, globals, memory or arguments', async () => {
  const runtime = { source };
  const first = await invoke(runtime, 'first');
  const [second, third] = await Promise.all([invoke(runtime, 'second'), invoke(runtime, 'third')]);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(third.cached, true);
  assert.equal(new Set([first.threadId, second.threadId, third.threadId]).size, 3);
  for (const result of [first, second, third]) {
    assert.equal(result.invocations, 1);
    assert.equal(result.initialByte, 0);
  }
  assert.equal(first.argument, 'first');
  assert.equal(second.argument, 'second');
  assert.equal(third.argument, 'third');
});

test('distinct and changed runtimes cannot receive another source bootstrap cache', async () => {
  const runtime = { source };
  await invoke(runtime, 'warm');
  assert.equal((await invoke({ source }, 'separate')).cached, false);
  runtime.source = source + '\n// revised trusted bootstrap';
  assert.equal((await invoke(runtime, 'revised')).cached, false);
  assert.equal((await invoke(runtime, 'revised again')).cached, true);
});

test('an unusable compilation cache falls back to the trusted source', async () => {
  const runtime = { source: source + `\nrequire('node:vm').Script.prototype.createCachedData = () => Buffer.from([0]);` };
  assert.equal((await invoke(runtime, 'first')).cached, false);
  const second = await invoke(runtime, 'second');
  assert.equal(second.cached, true);
  assert.equal(second.argument, 'second');
  assert.equal(second.invocations, 1);
});
