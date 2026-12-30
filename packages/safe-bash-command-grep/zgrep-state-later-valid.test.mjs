import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {writeFuseFile, readFuseFile} from '@poe-code/safe-fs/runtime-core';
import {createGrepCommand} from './dist/index.js';
// Recorded GNU grep3.11 output; memory-backed inputs, no native commands.
const fixtures = [
  {
    "label": "later-valid",
    "locale": "C.UTF-8",
    "route": "file",
    "args": [
      "hit",
      "data"
    ],
    "raw": "/21pc3MKaGl0Cg==",
    "expected": {
      "stdout": "aGl0Cg==",
      "stderr": "",
      "exitCode": 0
    }
  },
  {
    "label": "later-valid",
    "locale": "C",
    "route": "file",
    "args": [
      "hit",
      "data"
    ],
    "raw": "/21pc3MKaGl0Cg==",
    "expected": {
      "stdout": "aGl0Cg==",
      "stderr": "",
      "exitCode": 0
    }
  }
];
for (const c of fixtures) test(`UTF-8 match/context output ${c.label} ${c.locale} ${c.args.join(' ')}`, async () => {
 const fs=createMemoryFuseFileSystem(),out=[],err=[],cleanups=[];const input=Buffer.from(c.raw,'base64');
 try {
  await writeFuseFile(fs,'/data',input);
  const result=await createGrepCommand().execute({command:'grep',args:c.args,fs,cwd:'/',env:{LC_ALL:c.locale},stdin:(async function*(){})(),signal:new AbortController().signal,
   stdout:{async write(bytes){out.push(bytes.slice());}},stderr:{async write(bytes){err.push(bytes.slice());}},registerCleanup(fn){cleanups.push(fn);}});
  assert.deepEqual(Buffer.from(await readFuseFile(fs,'/data')),input);
  assert.deepEqual({stdout:Buffer.concat(out).toString('base64'),stderr:Buffer.concat(err).toString('base64'),exitCode:result.exitCode},c.expected);
 }finally{for(const cleanup of cleanups)await cleanup();await fs.destroy();}
});
