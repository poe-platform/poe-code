import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { defaultStorageCacheBytes } from '@poe-code/safe-fs/storage';
import { diff3 } from './command.js';
import { compareDiff3 } from './behavior.js';
import type { CommandContext } from 'safe-bash-contracts/command';

// Admit the effective caches and a small metadata allowance, not input-sized RAM.
const retainedBytes = 9 * defaultStorageCacheBytes + 1024 * 1024 + 4096;

test('streamed payloads and output pages share the invocation retention quota', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/ours', '/base', '/theirs']) await writeFuseFile(fs, path, new Uint8Array(1100000).fill(120));
  const context: CommandContext = { command: 'diff3', args: [], cwd: '/', env: {}, fs,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail('quota failure must not publish stdout'); } }, stderr: { async write() {} },
  };
  const result = await diff3(context, { files: ['ours', 'base', 'theirs'], merge: true, limits: { retainedBytes: 1200 } });
  assert.equal(result.exitCode, 2); assert.equal(result.error?.code, 'LIMIT');
  assert.ok(result.accounting.peakRetainedBytes <= 1200);
  const help = await diff3(context, { files: [], information: 'help', limits: { retainedBytes: 64 } });
  assert.equal(help.exitCode, 2); assert.equal(help.error?.code, 'LIMIT');
});

test('diff3 rejects retained-source revision changes before output', async () => {
  const fs = createMemoryFuseFileSystem();
  for (const path of ['/ours', '/base', '/theirs']) await writeFuseFile(fs, path, new TextEncoder().encode('old\n'));
  let closed = 0;
  const core=fs;
  const view = new Proxy(core,{get(target,key){
    if(key==='read')return async(...args:Parameters<typeof target.read>)=>{const bytes=await target.read(...args);await writeFuseFile(fs, '/ours',new TextEncoder().encode('external\n'));return bytes;};
    if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const result = await diff3({ command: 'diff3', args: [], cwd: '/', env: {}, fs: view,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() { assert.fail('stale input must not publish output'); } }, stderr: { async write() {} },
  }, { files: ['ours', 'base', 'theirs'], merge: true });
  assert.equal(result.exitCode, 2); assert.equal(result.error?.code, 'STATE');
  assert.equal(closed, 1);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['base', 'ours', 'theirs']);
});

for (const merge of [false, true]) test(`diff3 uses caller storage and bounded output: merge=${merge}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const block = new Uint8Array(16384).fill(120);
  for (const path of ['/ours', '/base', '/theirs']) await writeFuseFile(fs, path, { async *[Symbol.asyncIterator]() {
    for (let i = 0; i < Math.ceil(defaultStorageCacheBytes / block.length); i++) yield block;
    yield new TextEncoder().encode(path === '/theirs' ? '\nnew\n' : '\nold\n');
  } });
  let storage = 0, pending = 0, maximum = 0;
  const output: Uint8Array[] = [];
  const core=fs;
  const view = new Proxy(core,{get(target,key){
    if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{storage++;return target.createAnonymous!(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const result = await diff3({ command: 'diff3', args: [], cwd: '/', env: {}, fs: view,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) {
      pending += bytes.length; maximum = Math.max(maximum, pending);
      await Promise.resolve(); output.push(bytes.slice()); pending -= bytes.length;
    } }, stderr: { async write() { assert.fail('unexpected diagnostic'); } },
  } satisfies CommandContext, { files: ['ours', 'base', 'theirs'], merge, limits: { retainedBytes } });
  assert.equal(result.exitCode, 0);
  assert.ok(result.accounting.peakRetainedBytes <= retainedBytes);
  assert.equal(result.accounting.retainedBytes, 0);
  assert.ok(storage > 0, 'document payloads must spill through injected storage');
  assert.ok(maximum <= 16384); assert.equal(pending, 0);
  const expected = compareDiff3(await Promise.all(['/ours', '/base', '/theirs'].map(path => readFuseFile(fs, path))), { files: ['ours', 'base', 'theirs'], merge });
  assert.deepEqual(Buffer.concat(output), Buffer.from(expected.stdout));
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['base', 'ours', 'theirs']);
});

for (const failure of ['none', 'spill', 'read', 'write', 'cancel'] as const) test(`diff3 retires caller resources after ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const block = new Uint8Array(16384).fill(120);
  for (const path of ['/ours', '/base', '/theirs']) await writeFuseFile(fs, path, { async *[Symbol.asyncIterator]() {
    for (let i = 0; i < Math.ceil(defaultStorageCacheBytes / block.length); i++) yield block;
    yield new Uint8Array([10]);
  } });
  const controller = new AbortController(), reason = new Error('injected diff3 failure');
  let opened = 0, closed = 0, writes = 0, outstanding = 0;
  const core=fs,scratch=new Set<unknown>();
  const view = new Proxy(core,{get(target,key){
    if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const file=await target.createAnonymous!(...args);scratch.add(file.fh);opened++;return file;};
    if(key==='open')return async(...args:Parameters<typeof target.open>)=>{const fh=await target.open(...args);opened++;return fh;};
    if(key==='write')return async(...args:Parameters<NonNullable<typeof target.write>>)=>{assert.ok(args[3].length<=16384);if(failure==='spill'&&scratch.has(args[1]))throw reason;return target.write!(...args);};
    if(key==='read')return async(...args:Parameters<typeof target.read>)=>{assert.ok(args[3]<=65536);if(failure==='read'&&!scratch.has(args[1]))throw reason;return target.read(...args);};
    if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closed++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const operation = diff3({ command: 'diff3', args: [], cwd: '/', env: {}, fs: view,
    signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) {
      outstanding += bytes.length; assert.ok(outstanding <= 16384);
      try {
        await Promise.resolve();
        if (++writes === 3) {
          if (failure === 'write') throw reason;
          if (failure === 'cancel') controller.abort(reason);
        }
      } finally { outstanding -= bytes.length; }
    } }, stderr: { async write() { assert.fail('unexpected diagnostic'); } },
  }, { files: ['ours', 'base', 'theirs'], merge: true, limits: { retainedBytes } });
  if (failure === 'none') assert.equal((await operation).exitCode, 0);
  else await assert.rejects(operation, error => error === reason);
  assert.equal(opened, closed); assert.equal(outstanding, 0);
  assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), ['base', 'ours', 'theirs']);
});
