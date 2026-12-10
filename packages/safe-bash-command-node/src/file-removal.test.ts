import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile, readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(fs: FuseFileSystem, source: string, signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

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

for (const failure of ['none','access','unsupported','cancel'] as const) {
  test('rmdirSync releases path references after ' + failure, async () => {
    const memory = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel removal');
    let lookups = 0, forgotten = 0;
    const fs = new Proxy(memory, { get(target, key) {
      if(key === 'lookup') return async (...args: Parameters<FuseFileSystem['lookup']>) => { const entry = await target.lookup(...args); lookups++; return entry; };
      if(key === 'forget') return async (...args: Parameters<FuseFileSystem['forget']>) => { forgotten += args[1]; return target.forget(...args); };
      if(key === 'rmdir') {
        if(failure === 'unsupported') return undefined;
        return async (...args: Parameters<NonNullable<FuseFileSystem['rmdir']>>) => {
          if(failure === 'access') throw new FsError('EACCES');
          if(failure === 'cancel') { controller.abort(reason); throw reason; }
          return target.rmdir!(...args);
        };
      }
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } });
    try {
      await mkdirFusePath(memory, '/parent/empty', {recursive:true});
      const execute = () => run(fs, `try { require('fs').rmdirSync('/parent/empty'); } catch(error) { console.log(error.code); }`, controller.signal);
      if(failure === 'cancel') await assert.rejects(execute, error => error === reason);
      else {
        const result = await execute(); assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, failure === 'none' ? '' : failure === 'access' ? 'EACCES\n' : 'ENOTSUP\n');
      }
      assert.equal(forgotten, lookups);
    } finally { await memory.destroy(); }
  });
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
