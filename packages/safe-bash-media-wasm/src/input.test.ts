import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { mediaWasmLimits, runMediaWasm } from '../dist/index.js';
import { receiveReply } from './transport.js';

for (const maxInputBytes of [6, 5]) test(`source accounting across seeks, reopen and generated scratch with a ${maxInputBytes}-byte budget`, async () => {
  const fs = createMemoryFuseFileSystem();
  let charged = 0, diagnostics = '';
  try {
    await writeFuseFile(fs, '/input', new TextEncoder().encode('source'));
    const result = await runMediaWasm({ command: 'tool', args: [], cwd: '/', env: {}, fs,
      stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      inputBudget: { maxBytes: 6, check(bytes) { charged = bytes; assert.ok(bytes <= 6); } },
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
    assert.equal(result.exitCode, maxInputBytes === 6 ? 0 : 1, diagnostics);
    if (maxInputBytes === 5) assert.match(diagnostics, /Media input limit exceeded/);
    assert.equal(charged, 6);
  } finally { await fs.destroy(); }
});
