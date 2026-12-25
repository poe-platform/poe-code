import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source: string, fileBytes = 1024) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    await writeFuseFile(fs, '/file', new TextEncoder().encode('abcdef\n'));
    const result = await createNodeCommand({ limits: { fileBytes } }).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr, bytes: Buffer.from(await readFuseFile(fs, '/file')).toString('hex') };
  } finally { await fs.destroy(); }
}

test('pathname and descriptor truncation preserve the prefix and zero-fill growth', async () => {
  assert.deepEqual(await run(`
    import {truncateSync,ftruncateSync} from 'node:fs';
    const fs=require('fs'),a=require('assert/strict');
    a.equal(truncateSync(new URL('file:///file'),3),undefined);
    console.log(fs.readFileSync('/file').toString('hex'));
    const fd=fs.openSync('/file','r+');ftruncateSync(fd,6);fs.closeSync(fd);
    console.log(fs.readFileSync('/file').toString('hex'));
  `), { exitCode: 0, stdout: '616263\n616263000000\n', stderr: '', bytes: '616263000000' });
});

test('callbacks, promises and handles truncate without moving retained descriptor cursors', async () => {
  const result = await run(`
    import {truncate} from 'node:fs/promises';
    const fs=require('fs'),a=require('assert/strict');
    const path=Buffer.from('/file');let synchronous=true;
    const done=new Promise((resolve,reject)=>fs.truncate(path,3,error=>{
      if(error)return reject(error);a.equal(synchronous,false);resolve();
    }));
    path.fill(120);synchronous=false;await done;
    a.equal(await truncate('/file',6),undefined);
    const f=await fs.promises.open('/file','r+'),head=Buffer.alloc(2);
    await f.read(head);a.equal(head.toString(),'ab');
    fs.renameSync('/file','/retained');fs.writeFileSync('/file','replacement');
    a.equal(await f.truncate(1),undefined);await f.truncate(4);
    await f.write('X');
    a.equal(fs.readFileSync('/retained').toString('hex'),'61005800');
    fs.truncateSync(f.fd,2);
    await new Promise((resolve,reject)=>fs.ftruncate(f.fd,5,error=>error?reject(error):resolve()));
    await f.write('Y');a.equal(fs.readFileSync('/retained').toString('hex'),'6100005900');
    await new Promise((resolve,reject)=>fs.truncate(f.fd,error=>error?reject(error):resolve()));
    a.equal((await f.stat()).size,0);await f.close();
    await a.rejects(f.truncate(),{code:'EBADF'});
    const fd=fs.openSync('/retained','a+');
    await new Promise((resolve,reject)=>fs.ftruncate(fd,error=>error?reject(error):resolve()));
    fs.closeSync(fd);await truncate('/retained');
    a.equal(fs.readFileSync('/file','utf8'),'replacement');
    console.log('passed');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'passed\n');
});

test('invalid lengths, missing files and read-only or closed descriptors fail without changes', async () => {
  assert.deepEqual(await run(`
    const fs=require('fs'),a=require('assert/strict'),fd=fs.openSync('/file','r');
    for(const [length,code] of [[null,'ERR_INVALID_ARG_TYPE'],['3','ERR_INVALID_ARG_TYPE'],
      [1.5,'ERR_OUT_OF_RANGE'],[NaN,'ERR_OUT_OF_RANGE'],[Infinity,'ERR_OUT_OF_RANGE'],
      [Number.MAX_SAFE_INTEGER+1,'ERR_OUT_OF_RANGE']]){
      a.throws(()=>fs.truncateSync('/file',length),{code});
      a.throws(()=>fs.ftruncate(fd,length,()=>{}),{code});
      await a.rejects(fs.promises.truncate('/file',length),{code});
    }
    a.throws(()=>fs.truncate('/file',1),{name:'TypeError'});
    a.throws(()=>fs.ftruncateSync(fd,0),{code:'EINVAL'});
    await a.rejects(new Promise((resolve,reject)=>fs.ftruncate(fd,0,error=>error?reject(error):resolve())),{code:'EINVAL'});
    const handle=await fs.promises.open('/file','r');await a.rejects(handle.truncate(),{code:'EINVAL'});await handle.close();
    fs.closeSync(fd);a.throws(()=>fs.ftruncateSync(fd,0),{code:'EBADF'});
    await a.rejects(fs.promises.truncate('/missing',1),{code:'ENOENT'});
    a.equal(fs.existsSync('/missing'),false);
    fs.writeFileSync('/negative','abc');fs.truncateSync('/negative',-1);a.equal(fs.statSync('/negative').size,0);
    fs.writeFileSync('/default','abc');fs.truncateSync('/default');a.equal(fs.statSync('/default').size,0);
    console.log('passed');
  `), { exitCode: 0, stdout: 'passed\n', stderr: '', bytes: '6162636465660a' });
});

test('truncation rejects growth beyond the invocation file limit before changing the file', async () => {
  const result = await run(`require('fs').truncateSync('/file',33)`, 32);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /file limit exceeded/);
  assert.equal(result.bytes, '6162636465660a');
});
