import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile, readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeLimits } from './index.js';

async function run(fs: FuseFileSystem, source: string, signal = new AbortController().signal, limits: Partial<NodeLimits> = {}) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand({ limits }).execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const api of ['sync', 'callback', 'promise']) {
  test('rm ' + api + ' removes trees and links, preserves siblings, and reports errors', async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/work/nested/deep', { recursive: true });
      await mkdirFusePath(fs, '/work/empty');
      await writeFuseFile(fs, '/work/nested/deep/file', Uint8Array.of(42));
      await writeFuseFile(fs, '/work/a.txt', Uint8Array.of(65));
      await writeFuseFile(fs, '/work/café.txt', Uint8Array.of(66));
      await symlinkFusePath(fs, '/work/a.txt', '/work/nested/link');
      await symlinkFusePath(fs, '/work', '/work/nested/cycle');
      await symlinkFusePath(fs, '/missing', '/work/dangling');
      await symlinkFusePath(fs, '/work/nested/deep', '/alias');
      const result = await run(fs, `
        import {rmSync,rm} from 'node:fs';
        import {rm as promiseRm} from 'node:fs/promises';
        const fs=require('fs'),a=require('assert/strict');
        const remove=${api === 'sync' ? 'async (...args)=>rmSync(...args)' : api === 'promise' ? 'promiseRm' : `(...args)=>new Promise((resolve,reject)=>{
          let synchronous=true;
          rm(...args,error=>{a.equal(synchronous,false);if(error)reject(error);else resolve();});
          synchronous=false;
        })`};
        await a.rejects(remove('/work/nested'),{code:'ERR_FS_EISDIR'});
        await a.rejects(remove('/work/empty',{force:true}),{code:'ERR_FS_EISDIR'});
        await a.rejects(remove('/missing'),{code:'ENOENT'});
        await remove('/missing',{recursive:true,force:true});
        await remove('/missing',{force:true});
        await remove('/work/dangling');
        a.throws(()=>fs.lstatSync('/work/dangling'),{code:'ENOENT'});
        await remove('/alias/../../empty',{recursive:true});
        a.equal(fs.existsSync('/work/empty'),false);
        process.chdir('/work');
        await remove(new URL('file:///work/nested'),{recursive:true});
        a.equal(fs.existsSync('nested'),false);
        a.deepEqual(fs.readdirSync('.').sort(),['a.txt','café.txt']);
        await remove(Buffer.from('a.txt'));await remove('café.txt',{recursive:true});
        a.deepEqual(fs.readdirSync('.'),[]);
        console.log('passed');
      `);
      assert.deepEqual(result, { exitCode: 0, stdout: 'passed\n', stderr: '' });
    } finally { await fs.destroy(); }
  });
}

test('rm validates options before mutation and captures callback arguments', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/tree');
    await writeFuseFile(fs, '/tree/file', Uint8Array.of(42));
    const result = await run(fs, `
      const fs=require('fs'),a=require('assert/strict');
      for(const options of [null,42,'bad',{recursive:1},{force:'true'}]) {
        a.throws(()=>fs.rmSync('/tree',options),{code:'ERR_INVALID_ARG_TYPE'});
        a.throws(()=>fs.rm('/tree',options,()=>{}),{code:'ERR_INVALID_ARG_TYPE'});
        await a.rejects(fs.promises.rm('/tree',options),{code:'ERR_INVALID_ARG_TYPE'});
      }
      a.throws(()=>fs.rm('/tree'),{name:'TypeError'});
      a.equal(fs.readFileSync('/tree/file').toString('hex'),'2a');
      const path=Buffer.from('/tree'),options={recursive:true};
      const done=new Promise((resolve,reject)=>fs.rm(path,options,error=>{
        if(error)return reject(error);a.equal(fs.existsSync('/tree'),false);resolve();
      }));
      path.fill(120);options.recursive=false;await done;
      console.log('passed');
    `);
    assert.deepEqual(result, { exitCode: 0, stdout: 'passed\n', stderr: '' });
  } finally { await fs.destroy(); }
});

test('recursive rm retains operation limits', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/tree');
    for (let i = 0; i < 12; i++) await writeFuseFile(fs, '/tree/' + i, Uint8Array.of(42));
    const result = await run(fs, `require('fs').rmSync('/tree',{recursive:true,force:true})`, undefined, { operations: 10 });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /operation.*limit exceeded/);
  } finally { await fs.destroy(); }
});

test('rmdirSync removes only empty directories and uses physical parent traversal', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/deep/sub', { recursive: true });
    await mkdirFusePath(fs, '/deep/empty');
    await mkdirFusePath(fs, '/full');
    await writeFuseFile(fs, '/full/keep', Uint8Array.of(42));
    await symlinkFusePath(fs, '/deep/sub', '/alias');
    await symlinkFusePath(fs, '/full', '/link');
    const result = await run(fs, `
      import {rmdirSync} from 'node:fs'; const fs = require('fs');
      rmdirSync('/alias/../empty'); console.log(fs.existsSync('/deep/empty'));
      process.chdir('/deep'); rmdirSync('sub/'); console.log(fs.existsSync('sub'));
      for(const path of ['/full','/full/keep','/link','/missing']) {
        try { rmdirSync(path); throw new Error('removed invalid target'); } catch(error) { console.log(error.code); }
      }
      for(const options of [{recursive:true},{retryDelay:1},'bad',42]) {
        try { rmdirSync('/full',options); throw new Error('accepted options'); } catch(error) { if(error.message==='accepted options')throw error; }
      }
      console.log(fs.readFileSync('/full/keep').toString('hex'),fs.readlinkSync('/link'));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'false\nfalse\nENOTEMPTY\nENOTDIR\nENOTDIR\nENOENT\n2a /full\n');
    assert.deepEqual(await readFuseFile(fs, '/full/keep'), Uint8Array.of(42));
  } finally { await fs.destroy(); }
});

for (const method of ['rmdir','unlink'] as const) {
for (const failure of ['none','access','unsupported','cancel'] as const) {
for (const recursive of [false, true]) {
  test((recursive ? 'recursive rm using ' : '') + method + 'Sync releases path references after ' + failure, async () => {
    const memory = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel removal');
    let lookups = 0, forgotten = 0;
    const fs = new Proxy(memory, { get(target, key) {
      if(key === 'lookup') return async (...args: Parameters<FuseFileSystem['lookup']>) => { const entry = await target.lookup(...args); lookups++; return entry; };
      if(key === 'forget') return async (...args: Parameters<FuseFileSystem['forget']>) => { forgotten += args[1]; return target.forget(...args); };
      if(key === method) {
        if(failure === 'unsupported') return undefined;
        return async (...args: Parameters<NonNullable<FuseFileSystem[typeof method]>>) => {
          if(failure === 'access') throw new FsError('EACCES');
          if(failure === 'cancel') { controller.abort(reason); throw reason; }
          return target[method]!(args[0],args[1],args[2]);
        };
      }
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    try {
      await mkdirFusePath(memory, '/parent', {recursive:true});
      if(method === 'rmdir')await mkdirFusePath(memory, '/parent/empty');
      else await writeFuseFile(memory, '/parent/empty', Uint8Array.of(42));
      const execute = () => run(fs, `try { ${recursive ? "require('fs').rmSync('/parent',{recursive:true,force:true})" : `require('fs')[${JSON.stringify(method+'Sync')}]('/parent/empty')`}; } catch(error) { console.log(error.code); }`, controller.signal);
      if(failure === 'cancel') await assert.rejects(execute, error => error === reason);
      else {
        const result = await execute(); assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, failure === 'none' ? '' : failure === 'access' ? 'EACCES\n' : 'ENOTSUP\n');
      }
      assert.equal(forgotten, lookups);
    } finally { await memory.destroy(); }
  });
}

}
}

test('temporary-file errno constants match guest errors without inheriting host errno values', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = new Proxy(memory, { get(target,key) {
    if(key === 'lookup') return async () => { throw Object.assign(new Error('provider missing'),{code:'ENOENT',errno:-999}); };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  } });
  try {
    const result=await run(fs, `
      import {constants} from 'node:os'; const fs=require('fs');
      console.log(constants.errno.ENOENT,constants.errno.EBADF);
      for(const action of [()=>fs.statSync('/missing'),()=>fs.closeSync(99)]) {
        try { action();throw new Error('no error'); } catch(error) { console.log(error.code,error.errno === -constants.errno[error.code]); }
      }
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'2 9\nENOENT true\nEBADF true\n');
  } finally {await memory.destroy();}
});

test('unlink sync and callbacks remove files and dangling links without removing directories or link targets',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs,'/deep/sub',{recursive:true});
    await writeFuseFile(fs,'/deep/file',Uint8Array.of(42));
    await symlinkFusePath(fs,'/deep/sub','/alias');
    await symlinkFusePath(fs,'/deep/file','/link');
    await symlinkFusePath(fs,'/missing','/dangling');
    const result=await run(fs,`
      import {unlinkSync,unlink} from 'node:fs';const fs=require('fs');
      unlinkSync('/link');console.log(fs.existsSync('/deep/file'));
      let synchronous=true;unlink('/dangling',error=>{if(error)throw error;if(synchronous)throw new Error('sync callback');console.log('removed');});
      unlink('/deep',error=>console.log(error.code));
      unlink('/missing',error=>console.log(error.code,error.errno===-require('os').constants.errno.ENOENT));
      try{unlink('/deep/file',null);}catch(error){console.log(error instanceof TypeError);}
      console.log(fs.existsSync('/deep/file'));synchronous=false;
      unlink('/alias/../file',error=>{if(error)throw error;console.log(fs.existsSync('/deep/file'));});
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'true\ntrue\ntrue\nremoved\nEISDIR\nENOENT true\nfalse\n');
  } finally {await fs.destroy();}
});
