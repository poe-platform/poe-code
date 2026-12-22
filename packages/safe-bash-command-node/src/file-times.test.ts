import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    await writeFuseFile(fs, '/file', Uint8Array.of(84, 73, 77, 69, 0, 255));
    await symlinkFusePath(fs, '/file', '/link');
    const result = await createNodeCommand().execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('utimes and read-only descriptor futimes preserve recorded fractional timestamps and payload', async () => {
  assert.deepEqual(await run(`
    import {utimesSync, futimesSync} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    utimesSync('/link', 1.75, new Date(1700000000125));
    let s=fs.statSync('/file'),b=fs.statSync('/file',{bigint:true});
    a.equal(s.atimeMs,1750);a.equal(s.mtimeMs,1700000000125);
    a.equal(b.atimeNs,1750000000n);a.equal(b.mtimeNs,1700000000125000000n);
    a.throws(()=>utimesSync('/file',4,NaN),{code:'ERR_INVALID_ARG_TYPE'});
    s=fs.statSync('/file');a.equal(s.atimeMs,1750);a.equal(s.mtimeMs,1700000000125);
    const fd=fs.openSync('/file','r');futimesSync(fd,'4','9');
    b=fs.fstatSync(fd,{bigint:true});a.equal(b.atimeNs,4000000000n);a.equal(b.mtimeNs,9000000000n);
    fs.closeSync(fd);a.throws(()=>futimesSync(fd,1,2),{code:'EBADF'});
    a.equal(fs.readFileSync('/file').toString('hex'),'54494d4500ff');
    console.log('passed');
  `), { exitCode: 0, stdout: 'passed\n', stderr: '' });
});

test('timestamp callbacks capture paths and Dates before deferral, and promises update virtual metadata', async () => {
  assert.deepEqual(await run(`
    const fs=require('fs'),a=require('assert/strict');
    const path=Buffer.from('/file'),date=new Date(2500);let synchronous=true;
    const done=new Promise((resolve,reject)=>fs.utimes(path,date,3,(error)=>{
      if(error)return reject(error);a.equal(synchronous,false);resolve();
    }));
    path.fill(120);date.setTime(10000);synchronous=false;await done;
    a.equal(fs.statSync('/file').atimeMs,2500);
    await fs.promises.utimes('/file',4,5);a.equal(fs.statSync('/file').mtimeMs,5000);
    const f=await fs.promises.open('/file','r');await f.utimes(6,7);
    a.equal((await f.stat()).mtimeMs,7000);await f.close();
    await a.rejects(f.utimes(8,9),{code:'EBADF'});
    await a.rejects(fs.promises.utimes('/missing',1,2),{code:'ENOENT'});
    a.throws(()=>fs.utimes('/file',1,2),{name:'TypeError'});
    a.throws(()=>fs.utimes('/file',1,NaN,()=>{}),{code:'ERR_INVALID_ARG_TYPE'});
    a.equal('futimes' in fs.promises,false);
    console.log('passed');
  `), { exitCode: 0, stdout: 'passed\n', stderr: '' });
});

test('futimes updates the retained inode after unlink and replacement', async () => {
  assert.deepEqual(await run(`
    const fs=require('fs'),a=require('assert/strict');const fd=fs.openSync('/file','r');
    fs.unlinkSync('/file');fs.writeFileSync('/file','replacement');fs.utimesSync('/file',10,11);
    await new Promise((resolve,reject)=>fs.futimes(fd,12,13,error=>error?reject(error):resolve()));
    a.equal(fs.fstatSync(fd).mtimeMs,13000);a.equal(fs.statSync('/file').mtimeMs,11000);
    fs.closeSync(fd);console.log('passed');
  `), { exitCode: 0, stdout: 'passed\n', stderr: '' });
});
