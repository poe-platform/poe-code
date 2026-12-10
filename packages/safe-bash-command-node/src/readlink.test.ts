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
