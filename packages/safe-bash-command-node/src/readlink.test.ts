import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs: FuseFileSystem, source: string, options?: NodeCommandsOptions, signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('callback and promise readlink preserve target text, buffers and filesystem errors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, `
      import {readlink} from 'node:fs';
      import {readlink as readlinkPromise} from 'node:fs/promises';
      const fs=require('fs'),a=require('assert/strict');
      a.equal(readlink,fs.readlink);a.equal(readlinkPromise,fs.promises.readlink);
      fs.writeFileSync('café.txt','data');fs.symlinkSync('café.txt','link');
      fs.symlinkSync('absent','dangling');
      const callbackReadlink=(...args)=>new Promise((resolve,reject)=>readlink(...args,(error,target)=>error?reject(error):resolve(target)));
      for(const read of [fs.readlinkSync,callbackReadlink,readlinkPromise]){
        console.log(await read('link'));
        const target=await read(Buffer.from('link'),{encoding:'buffer'});
        console.log(Buffer.isBuffer(target),target.toString('hex'));
        console.log(await read('link','hex'),await read('dangling'));
        for(const path of ['missing','café.txt']){
          try{await read(path);a.fail('invalid link accepted');}catch(error){console.log(error.code);}
        }
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    // Recorded with native Node 26.15.0.
    assert.equal(result.stdout, 'café.txt\ntrue 636166c3a92e747874\n636166c3a92e747874 absent\nENOENT\nEINVAL\n'.repeat(3));
    assert.equal(result.stderr, '');
  } finally { await fs.destroy(); }
});

test('readlink callbacks capture arguments, validate synchronously and complete once asynchronously', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, `
      const fs=require('fs'),a=require('assert/strict');
      fs.symlinkSync('café.txt','link');fs.writeFileSync('file','data');
      let synchronous=true,calls=0;
      const path=Buffer.from('link'),options={encoding:'buffer'};
      const done=new Promise(resolve=>{
        a.equal(fs.readlink(path,options,(...args)=>{
          calls++;a.equal(synchronous,false);a.equal(args.length,2);a.equal(args[0],null);
          a.equal(Buffer.isBuffer(args[1]),true);a.equal(args[1].toString(),'café.txt');resolve();
        }),undefined);
      });
      path.fill(120);options.encoding='bogus';synchronous=false;await done;
      for(const [path,code] of [['missing','ENOENT'],['file','EINVAL']]){
        synchronous=true;
        const done=new Promise(resolve=>fs.readlink(path,(...args)=>{
          calls++;a.equal(synchronous,false);a.equal(args.length,1);a.equal(args[0].code,code);resolve();
        }));
        synchronous=false;await done;
      }
      a.throws(()=>fs.readlink('link',null),{name:'TypeError'});
      for(const [path,options] of [[42,undefined],['bad\\0path',undefined],['link','bogus']]){
        a.throws(()=>fs.readlink(path,options,()=>a.fail('invalid call scheduled')),{name:'TypeError'});
        await a.rejects(fs.promises.readlink(path,options),{name:'TypeError'});
      }
      a.equal(calls,3);console.log('passed');
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'passed\n');
    assert.equal(result.stderr, '');
  } finally { await fs.destroy(); }
});

test('readlink callback exceptions and rejections fail without invoking the callback twice', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await symlinkFusePath(fs, 'target', '/link');
    for (const path of ['link', 'missing']) for (const callback of [`()=>{console.log('called');throw new Error('callback failed')}`, `async()=>{console.log('called');throw new Error('callback failed')}`]) {
      const result = await run(fs, `require('fs').readlink('${path}',${callback})`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, 'called\n');
      assert.match(result.stderr, /callback failed/);
    }
  } finally { await fs.destroy(); }
});

test('readlinkSync preserves relative and dangling targets and physical parent traversal', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/deep/sub', { recursive: true });
    await writeFuseFile(fs, '/file', Uint8Array.of(42));
    await symlinkFusePath(fs, '../file', '/deep/link');
    await symlinkFusePath(fs, '/absent', '/dangling');
    await symlinkFusePath(fs, '/deep/sub', '/alias');
    const result = await run(fs, `
      import {readlinkSync} from 'node:fs';
      console.log(readlinkSync('/alias/../link'),readlinkSync('/dangling'));
      process.chdir('/deep');console.log(readlinkSync('link'));
      for(const path of ['/file','/deep','/alias/','/missing','/file/child']){
        try{readlinkSync(path);throw new Error('invalid link accepted');}catch(error){console.log(error.code);}
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '../file /absent\n../file\nEINVAL\nEINVAL\nEINVAL\nENOENT\nENOTDIR\n');
  } finally { await fs.destroy(); }
});

test('readlinkSync supports raw target bytes and validates encodings before looking up paths', async () => {
  const memory = createMemoryFuseFileSystem();
  let reads = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'readlink') return async () => { reads++; return Uint8Array.of(255,97); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await symlinkFusePath(memory, 'unused', '/link');
    const result = await run(fs, `
      const {readlinkSync}=require('fs');
      const bytes=readlinkSync('/link',{encoding:'buffer'});
      console.log(Buffer.isBuffer(bytes),bytes.toString('hex'),readlinkSync('/link','hex'),readlinkSync('/link'));
      for(const [path,options]of [[42,undefined],['bad\\0path',undefined],['/link','bogus'],['/link',{unknown:true}]]){
        let failed=false;try{readlinkSync(path,options);}catch{failed=true;}if(!failed)throw new Error('invalid arguments');
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true ff61 ff61 �a\n');
    assert.equal(reads, 3);
  } finally { await memory.destroy(); }
});

for (const failure of ['none','limit','access','cancel'] as const) {
test('readlinkSync releases retained lookup references after ' + failure, async () => {
  const memory = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('cancel link read');
  let lookups = 0, forgotten = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'lookup') return async (...args: Parameters<FuseFileSystem['lookup']>) => { const entry = await target.lookup(...args); lookups++; return entry; };
    if (key === 'forget') return async (...args: Parameters<FuseFileSystem['forget']>) => { forgotten += args[1]; return target.forget(...args); };
    if (key === 'readlink') return async (...args: Parameters<FuseFileSystem['readlink']>) => {
      if (failure === 'access') throw new FsError('EACCES');
      if (failure === 'cancel') controller.abort(reason);
      return target.readlink(...args);
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await symlinkFusePath(memory, 'long-link-target', '/link');
    const execute = () => run(fs, `try{console.log(require('fs').readlinkSync('/link'));}catch(error){console.log(error.code);}`, failure === 'limit' ? { limits: { fileBytes: 8 } } : undefined, controller.signal);
    if (failure === 'cancel') await assert.rejects(execute, error => error === reason);
    else {
      const result = await execute();
      assert.equal(result.exitCode, failure === 'limit' ? 1 : 0, result.stderr);
      if (failure === 'limit') assert.match(result.stderr, /link target limit exceeded/);
      else assert.equal(result.stdout, failure === 'access' ? 'EACCES\n' : 'long-link-target\n');
    }
    assert.ok(lookups > 0);
    assert.equal(forgotten, lookups);
  } finally { await memory.destroy(); }
});
}
