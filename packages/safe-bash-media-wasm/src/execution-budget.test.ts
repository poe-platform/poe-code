import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

const runtime = {
  source: `async function createMedia(options) {
    const {parentPort,workerData}=require('node:worker_threads');
    const control=new Int32Array(workerData.shared,0,4),payload=new Uint8Array(workerData.shared,16);
    const receiveReply=${receiveReply.toString()};
    for(let index=0;index<2;index++) {
      parentPort.postMessage({op:'stat',args:['/input']});
      const reply=receiveReply(control,payload);
      if(reply.error) throw new Error(reply.error.message);
    }
    options.print('64');
    parentPort.postMessage({exitCode:0});
    await new Promise(()=>{});
  }`,
  module: WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)),
  threaded: false,
};

for (const stop of [1, 'after metadata', Infinity]) test(`owner execution budget stops metadata work at check ${stop}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode('original');
  const reason = new Error('owner refused metadata');
  let checks = 0, reads = 0, reserved = 0, stdout = '', stderr = '';
  const observed = { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) {
    const result = await fs.lookup(...args);
    reads++;
    return result;
  } };
  try {
    await writeFuseFile(fs, '/input', original);
    const execution = runMediaWasm({ command: 'soxi', args: [], cwd: '/', env: {}, fs: observed,
      stdin: toByteSource(''), signal: AbortSignal.timeout(2000),
      checkBudget() {
        checks++;
        if (checks === stop || stop === 'after metadata' && reads > 0) throw reason;
      },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }, runtime, mediaWasmLimits());
    if (stop === Infinity) {
      assert.deepEqual(await execution, { exitCode: 0 });
      assert.equal(stdout, '64\n');
      assert.ok(checks >= 4);
    } else {
      await assert.rejects(execution, error => error === reason);
      assert.equal(stdout, '');
      if (stop === 1) assert.equal(reads, 0);
      else assert.ok(reads > 0);
    }
    assert.equal(stderr, '');
    assert.equal(reserved, 0);
    assert.deepEqual(await readFuseFile(fs, '/input'), original);
  } finally { await fs.destroy(); }
});

for (const reason of [new Error('owner refused CPU work'), undefined]) test(`owner can stop worker computation with ${String(reason)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let running = false, checks = 0, writes = 0, reserved = 0;
  try {
    await assert.rejects(runMediaWasm({ command: 'soxi', args: [], cwd: '/', env: {}, fs,
      stdin: (async function* () { running = true; yield Uint8Array.of(1); })(), signal: AbortSignal.timeout(2000),
      checkBudget() { checks++; if (running) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }, { ...runtime, source: `async function createMedia() {
      const {parentPort,workerData}=require('node:worker_threads');
      const control=new Int32Array(workerData.shared,0,4),payload=new Uint8Array(workerData.shared,16);
      const receiveReply=${receiveReply.toString()};
      parentPort.postMessage({op:'stdin',args:[1]});
      receiveReply(control,payload);
      for (;;) {}
    }` }, mediaWasmLimits()), error => error === reason);
    assert.ok(checks >= 2);
    assert.equal(running, true);
    assert.equal(writes, 0);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
