import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

const runtime = {
  source: `async function createMedia() {
    const {parentPort,workerData}=require('node:worker_threads');
    const control=new Int32Array(workerData.shared,0,4),payload=new Uint8Array(workerData.shared,16);
    const receiveReply=${receiveReply.toString()};
    function request(op,...args) {
      parentPort.postMessage({op,args});
      const reply=receiveReply(control,payload);
      if(reply.error) throw new Error(reply.error.message);
      return reply.value;
    }
    if(request('stdin',0).length) throw new Error('nonempty zero-length read');
    for (;;) {
      const bytes=request('stdin',2);
      if(!bytes.length) break;
      request('stdout',bytes);
    }
    parentPort.postMessage({exitCode:0});
    await new Promise(()=>{});
  }`,
  module: WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
  threaded: false,
};

test('stdin forwards owned fragments without allocating a copy for each read', async t => {
  const fs = createMemoryFuseFileSystem();
  const original = Uint8Array.of(91, 92, 93, 94, 95);
  const expected = [...original], received: number[] = [];
  const slice = Uint8Array.prototype.slice;
  let copiedBytes = 0;
  t.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, start?: number, end?: number) {
    const result = slice.call(this, start, end);
    if (this.length === expected.length && this[0] === expected[0]) copiedBytes += result.length;
    return result;
  });
  try {
    assert.deepEqual(await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
      stdin: (async function* () { yield original; })(), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) {
        received.push(...bytes);
        // The producer still owns its input; later reads must use the owned fragment.
        original.fill(0);
      } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    }, runtime, mediaWasmLimits()), { exitCode: 0 });
    assert.deepEqual(received, expected);
    assert.equal(copiedBytes, 0, 'the shared transport already copies every read');
  } finally { await fs.destroy(); }
});

for (const scheduling of ['immediate', 'timer'] as const) {
  for (const reason of [new Error('cancel stdin refill'), null]) {
    test(`${scheduling} cancellation interrupts empty stdin chunks and preserves ${String(reason)}`, async (t) => {
      if (scheduling === 'timer') t.mock.property(globalThis, 'setImmediate', undefined);
      t.mock.method(performance, 'now', () => 0);
      t.mock.method(Date, 'now', () => 0);
      const fs = createMemoryFuseFileSystem();
      const controller = new AbortController();
      const empty = new Uint8Array();
      let pulls = 0, retired = 0, writes = 0, reserved = 0;
      let pullsAtAbort = 0;
      let immediate: ReturnType<typeof setImmediate> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const charged: number[] = [];
      const abort = () => { pullsAtAbort = pulls; controller.abort(reason); };
      const stdin = (async function* () {
        try {
          if (scheduling === 'immediate') immediate = setImmediate(abort);
          else timer = setTimeout(abort, 0);
          for (let index = 0; index < 1024; index++) {
            pulls++;
            yield empty;
          }
          pulls++;
          yield Uint8Array.of(1);
        } finally { retired++; }
      })();
      try {
        await assert.rejects(runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
          stdin, signal: controller.signal,
          inputBudget: { maxBytes: 1, check(bytes) { charged.push(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
          stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
        }, runtime, mediaWasmLimits({ maxInputBytes: 1 })), error => error === reason);
        assert.ok(pullsAtAbort > 0 && pullsAtAbort <= 64, `cancelled after ${pullsAtAbort} pulls`);
        assert.equal(pulls, pullsAtAbort, 'no pulls after cancellation');
        assert.equal(retired, 1);
        assert.equal(writes, 0);
        assert.equal(reserved, 0);
        assert.ok(charged.length > 0);
        assert.ok(charged.every(bytes => bytes === 0));
      } finally {
        if (immediate) clearImmediate(immediate);
        if (timer) clearTimeout(timer);
        await fs.destroy();
      }
    });
  }
}

for (const emptyChunks of [0, 130]) {
  for (const payload of [new Uint8Array(), Uint8Array.of(1, 2, 3, 4, 5)]) {
    test(`stdin preserves bytes and backpressure with ${emptyChunks} empties and ${payload.length} bytes`, async () => {
      const fs = createMemoryFuseFileSystem();
      const received: number[] = [], charged: number[] = [];
      const empty = new Uint8Array();
      let pulls = 0, retired = 0, reserved = 0;
      const stdin = (async function* () {
        try {
          for (let index = 0; index < emptyChunks; index++) { pulls++; yield empty; }
          if (payload.length) { pulls++; yield payload; }
          assert.deepEqual(received, [...payload], 'do not pull past a buffered fragment');
        } finally { retired++; }
      })();
      try {
        const result = await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
          stdin, signal: AbortSignal.timeout(5000),
          inputBudget: { maxBytes: payload.length, check(bytes) { charged.push(bytes); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
          stdout: { async write(bytes) { received.push(...bytes); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        }, runtime, mediaWasmLimits({ maxInputBytes: Math.max(1, payload.length) }));
        assert.deepEqual(result, { exitCode: 0 });
        assert.deepEqual(received, [...payload]);
        assert.deepEqual(charged, [...Array<number>(emptyChunks).fill(0), ...(payload.length ? [payload.length] : [])]);
        assert.equal(pulls, emptyChunks + (payload.length ? 1 : 0));
        assert.equal(retired, 1);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
