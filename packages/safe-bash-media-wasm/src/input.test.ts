import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

for (const [maxInputBytes, stream] of [[6, false], [5, false], [6, true]] as const) test(`source accounting across seeks, reopen and generated scratch: budget=${maxInputBytes}, stream=${stream}`, async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = stream ? { ...memory, async getattr(...args: Parameters<typeof memory.getattr>) {
    const attr = await memory.getattr(...args);
    return attr.type === 'file' ? { ...attr, type: 'character' as const, size: 0n } : attr;
  } } : memory;
  let charged = 0, diagnostics = '';
  try {
    await writeFuseFile(memory, '/input', new TextEncoder().encode('source'));
    const result = await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      inputBudget: { maxBytes: 6, check(bytes) { charged = bytes; } },
      stdout: { async write() {} }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
    }, {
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
        for(let iteration=0;iteration<3;iteration++) {
          const id=request('open','/input',0,0);
          request('read',id,6,0);
          request('read',id,6,0);
          request('close',id);
        }
        const scratch=request('open','/scratch',66,384);
        request('write',scratch,new Uint8Array(8),0);
        request('close',scratch);
        const reopened=request('open','/scratch',0,0);
        request('read',reopened,8,0);
        request('close',reopened);
        parentPort.postMessage({exitCode:0});
        await new Promise(()=>{});
      }`,
      module: await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
    }, mediaWasmLimits({ maxInputBytes }));
    assert.equal(result.exitCode, maxInputBytes === 6 && !stream ? 0 : 1, diagnostics);
    if (maxInputBytes === 5 || stream) assert.match(diagnostics, /Media input limit exceeded/);
    assert.equal(charged, stream ? 12 : 6);
  } finally { await fs.destroy(); }
});

for (const source of ['stdin', 'file']) test(`caller input budget failure retires ${source} even when media ignores read errors`, async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error('caller input limit');
  let reserved = 0, charged = 0, stdout = '', stderr = '';
  try {
    await writeFuseFile(fs, '/input', Uint8Array.of(1, 2, 3));
    await assert.rejects(runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(Uint8Array.of(1, 2, 3)), signal: AbortSignal.timeout(2000),
      inputBudget: { maxBytes: 2, check(bytes) { charged = bytes; throw reason; } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }, {
      source: `async function createMedia() {
        const {parentPort,workerData}=require('node:worker_threads');
        const control=new Int32Array(workerData.shared,0,4),payload=new Uint8Array(workerData.shared,16);
        const receiveReply=${receiveReply.toString()};
        function request(op,...args) {
          parentPort.postMessage({op,args});
          return receiveReply(control,payload).value;
        }
        ${source === 'stdin' ? "request('stdin',3);" : "const id=request('open','/input',0,0); request('read',id,3,0);"}
        parentPort.postMessage({exitCode:0});
        await new Promise(()=>{});
      }`,
      module: await WebAssembly.compile(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)), threaded: false,
    }, mediaWasmLimits()), error => error === reason);
    assert.equal(charged, 3);
    assert.equal(reserved, 0);
    assert.equal(stdout, '');
    assert.equal(stderr, '');
  } finally { await fs.destroy(); }
});
