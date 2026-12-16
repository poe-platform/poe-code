import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile, mkdirFusePath, symlinkFusePath, setattrFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(fs: FuseFileSystem, source: string) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('stat and lstat distinguish files, directories, dangling links and trailing slash traversal', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', Uint8Array.of(1,2,3));
    await mkdirFusePath(fs, '/dir');
    await symlinkFusePath(fs, '/file', '/link');
    await symlinkFusePath(fs, '/absent', '/dangling');
    await symlinkFusePath(fs, '/dir', '/directory-link');
    const result = await run(fs, `
      const fs=require('fs');
      console.log(fs.statSync('/link').isFile(),fs.lstatSync('/link').isSymbolicLink());
      console.log(fs.lstatSync('/dangling').isSymbolicLink(),fs.lstatSync('/directory-link/').isDirectory());
      console.log((await fs.promises.stat('/link')).size,(await fs.promises.lstat('/link')).isSymbolicLink());
      const actual=await new Promise((resolve,reject)=>fs.lstat('/link',(error,stat)=>error?reject(error):resolve(stat)));
      console.log(actual.isSymbolicLink());
      console.log(fs.statSync('/missing',{throwIfNoEntry:false}),fs.lstatSync('/file/child',{throwIfNoEntry:false}));
      try{fs.statSync('/dangling');}catch(error){console.log(error.code);}
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true true\ntrue true\n3 true\ntrue\nundefined undefined\nENOENT\n');
  } finally { await fs.destroy(); }
});

test('stat exposes supplied nanosecond timestamps as numeric milliseconds and guest Dates', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', new Uint8Array());
    await setattrFusePath(fs, '/file', { atimeNs: -1234567n, mtimeNs: 1700000000123456789n });
    const result = await run(fs, `
      const stat=require('fs').statSync('/file');
      console.log(stat.atimeMs,stat.mtimeMs,stat.atime instanceof Date,stat.mtime instanceof Date);
      console.log(stat.atime.getTime(),stat.mtime.getTime());
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '-1.234567 1700000000123.4568 true true\n-1 1700000000123\n');
  } finally { await fs.destroy(); }
});

test('stat leaves timestamps absent when the provider does not report them', async () => {
  const memory = createMemoryFuseFileSystem();
  const withoutTimes = (attr: Awaited<ReturnType<FuseFileSystem['getattr']>>) => {
    const copy = { ...attr }; delete copy.atimeNs; delete copy.mtimeNs; delete copy.ctimeNs; return copy;
  };
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'lookup') return async (...args: Parameters<FuseFileSystem['lookup']>) => { const entry = await target.lookup(...args); return { ...entry, attr: withoutTimes(entry.attr) }; };
    if (key === 'getattr') return async (...args: Parameters<FuseFileSystem['getattr']>) => withoutTimes(await target.getattr(...args));
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(memory, '/file', new Uint8Array());
    const result = await run(fs, `const stat=require('fs').statSync('/file');console.log(stat.atime,stat.mtime,stat.ctime,stat.birthtime,stat.mtimeMs);`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'undefined undefined undefined undefined undefined\n');
  } finally { await memory.destroy(); }
});

test('all metadata APIs return Stats instances with shared type predicates', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', Uint8Array.of(1,2,3));
    await mkdirFusePath(fs, '/dir');
    const result = await run(fs, `
      import {Stats} from 'node:fs';
      const fs=require('fs');
      const entries=[fs.statSync('/file'),fs.lstatSync('/file'),await fs.promises.stat('/file'),
        await fs.promises.lstat('/file'),await new Promise((resolve,reject)=>fs.stat('/file',(error,s)=>error?reject(error):resolve(s)))];
      if(entries.some(s=>!(s instanceof fs.Stats) || s.constructor!==fs.Stats || !s.isFile()))throw new Error('Stats identity');
      if(Stats!==fs.Stats)throw new Error('ES module Stats identity');
      if(entries[0].isFile!==entries[1].isFile)throw new Error('predicates are not shared');
      const directory=fs.statSync('/dir');
      if(entries[0].isFile.call(directory) || !directory.isDirectory.call(directory))throw new Error('predicate receiver');
      for(const name of ['isBlockDevice','isCharacterDevice','isFIFO','isSocket','isSymbolicLink'])if(entries[0][name]())throw new Error(name);
      console.log(entries.length,directory instanceof fs.Stats);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '5 true\n');
  } finally { await fs.destroy(); }
});

test('stat callbacks defer completion and deliver lookup errors without swallowing callback failures', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', Uint8Array.of(1));
    const result = await run(fs, `
      const fs=require('fs'),order=[];
      const options={bigint:false};
      fs.stat('/file',options,(error,stat)=>{if(error)throw error;order.push('stat:'+stat.size);});
      options.bigint=true;
      fs.lstat('/missing',(error,stat)=>order.push(error.code+':'+stat));
      Promise.resolve().then(()=>order.push('promise'));order.push('sync');
      setImmediate(()=>console.log(order.join(',')));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'sync,promise,stat:1,ENOENT:undefined\n');
    for (const callback of [`()=>{throw new Error('stat callback failed');}`, `async()=>{throw new Error('stat callback failed');}`]) {
      const failed = await run(fs, `require('fs').stat('/file',${callback});`);
      assert.equal(failed.exitCode, 1);
      assert.match(failed.stderr, /stat callback failed/);
    }
  } finally { await fs.destroy(); }
});

test('stat rejects unsupported options and missing callbacks before filesystem access', async () => {
  const memory = createMemoryFuseFileSystem();
  let lookups = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'lookup') return async (...args: Parameters<FuseFileSystem['lookup']>) => { lookups++; return target.lookup(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    const result = await run(fs, `
      const fs=require('fs');
      for(const method of ['stat','lstat']) {
        for(const options of [{bigint:42},{extra:true},42]) {
          let failed=false;try{fs[method+'Sync']('/missing',options);}catch{failed=true;}
          if(!failed)throw new Error('unsupported sync options');
          failed=false;try{fs[method]('/missing',options,()=>{});}catch{failed=true;}
          if(!failed)throw new Error('unsupported callback options');
        }
        for(const path of [null,42,{},'bad\\0path']){let failed=false;try{fs[method](path,()=>{});}catch{failed=true;}if(!failed)throw new Error('invalid path was deferred');}
        let failed=false;try{fs[method]('/missing');}catch{failed=true;}
        if(!failed)throw new Error('missing callback accepted');
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(lookups, 0);
  } finally { await memory.destroy(); }
});


test('throwIfNoEntry does not hide provider access failures', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'lookup') return async () => { throw new FsError('EACCES'); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    const result = await run(fs, `
      for(const method of ['statSync','lstatSync']) {
        let code;try{require('fs')[method]('/private',{throwIfNoEntry:false});}catch(error){code=error.code;}
        if(code!=='EACCES')throw new Error('access failure was hidden');
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
  } finally { await memory.destroy(); }
});

test('BigInt metadata retains exact nanoseconds through all stat APIs', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', Uint8Array.of(1));
    await setattrFusePath(fs, '/file', { atimeNs: -1234567n, mtimeNs: 1700000000123456789n });
    const result = await run(fs, `
      const fs=require('fs');
      const stat=await fs.promises.stat('/file',{bigint:true});
      console.log(stat.atimeNs.toString(),stat.atimeMs.toString(),stat.mtimeNs.toString(),stat.mtimeMs.toString());
      const options={bigint:true};
      fs.stat('/file',options,(error,stat)=>{if(error)throw error;console.log(typeof stat.size,stat.mtimeNs.toString());});
      options.bigint=false;
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '-1234567 -1 1700000000123456789 1700000000123\nbigint 1700000000123456789\n');
  } finally { await fs.destroy(); }
});
