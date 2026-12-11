import { removeFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {createCommandArguments} from 'safe-bash-contracts';
import {bindFileOutputBudget} from 'safe-bash-contracts/filesystem-output-budget';
import {createMikeYqCommand} from './mike.js';
import { PagedStorage, defaultStorageCacheBytes } from '@poe-code/safe-fs/storage';

for(const mode of ['success','limit','cancel','publish','replace','write','finish'] as const)test(`retains in-place YQ output and cleans staging on ${mode}`,async t=>{
 // Exercise real eviction with one page without adding a command tuning option.
 const allocate = PagedStorage.prototype.allocate;
 t.mock.method(PagedStorage.prototype, 'allocate', function (this: PagedStorage, length: number) {
  if (length === 0) {
   assert.equal(Reflect.get(this, 'maxPages'), Math.floor(defaultStorageCacheBytes / Reflect.get(this, 'pageBytes')));
   Reflect.set(this, 'maxPages', 1);
  }
  return allocate.call(this, length);
 });
 const memory = createMemoryFuseFileSystem();
 const fs={...memory,createAnonymous:memory.createAnonymous!},controller=new AbortController(),failure=new Error('stopped'),source=new TextEncoder().encode('a: 1\n');
 await writeFuseFile(fs, '/input.yml', source);await setattrFusePath(fs, '/input.yml', { mode: 0o640 });
 const open = t.mock.method(fs, 'createAnonymous');
 const release = t.mock.method(fs, 'release');
 const forget = t.mock.method(fs, 'forget');
 const text='é😀'.repeat(20000);let largest=0,created=0,closed=0,diagnostic='';
 const filesystem={...fs,
  async publish(parent, name, data, options) {
   if(mode==='publish')throw failure;
   if(mode==='replace'){await removeFusePath(fs, '/input.yml');await writeFuseFile(fs, '/input.yml', new TextEncoder().encode('replacement'));}
   const source=(async function*(){
    created++;
    try {
     for await(const bytes of data){
      largest=Math.max(largest,bytes.length);assert.ok(bytes.length<=16384);
      yield bytes;
      if(mode==='cancel')controller.abort(failure);
      if(mode==='write')throw failure;
     }
     if(mode==='finish')throw failure;
    } finally {closed++;}
   })();
   return fs.publish!(parent,name,source,options);
  },
 } satisfies import('@poe-code/safe-fs').FuseFileSystem;
 const result=createMikeYqCommand({limits:mode==='limit'?{maxOutputBytes:100}:{}}).execute({command:'yq',...createCommandArguments(['-i','strenv(TEXT)','/input.yml']),cwd:'/',env:{TEXT:text},fs:filesystem,signal:controller.signal,
  stdin:{async *[Symbol.asyncIterator](){}},stdout:{async write(){assert.fail('unexpected stdout');}},stderr:{async write(bytes){diagnostic+=new TextDecoder().decode(bytes);}}});
 if(mode==='cancel'||mode==='publish'||mode==='write'||mode==='finish')await assert.rejects(Promise.resolve(result),error=>error===failure);
 else{const actual=await result;assert.equal(actual.exitCode,mode==='success'?0:1,diagnostic);}
 assert.equal(closed,created);
 assert.equal(open.mock.callCount(), mode === 'limit' ? 0 : 1);
 for (const call of open.mock.calls) {
  const staging = await call.result!;
  assert.equal(release.mock.calls.filter(call => call.arguments[0] === staging.ino && call.arguments[1] === staging.fh).length, 1);
  assert.equal(forget.mock.calls.filter(call => call.arguments[0] === staging.ino).length, 1);
 }
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry=>new TextDecoder().decode(entry.name)),['input.yml']);
 assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.yml')),mode==='success'?text+'\n':mode==='replace'?'replacement':'a: 1\n');
 if(mode==='success'){assert.ok(largest>0);assert.equal((await statFusePath(fs, '/input.yml')).mode!&0o777,0o640);}
});

test('preserves document separators across staged result batches',async()=>{
 const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/input.yml', new TextEncoder().encode('a: first\n---\na: second\n'));
 const result=await createMikeYqCommand().execute({command:'yq',...createCommandArguments(['-i','.a','/input.yml']),cwd:'/',env:{},fs: fs,signal:new AbortController().signal,stdin:{async *[Symbol.asyncIterator](){}},stdout:{async write(){assert.fail();}},stderr:{async write(bytes){assert.fail(new TextDecoder().decode(bytes));}}});
 assert.equal(result.exitCode,0);assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.yml')),'first\n---\nsecond\n');
});

for (const reject of [false, true]) test(`charges retained output to invocation budget (reject=${reject})`, async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, '/input.yml', new TextEncoder().encode('a: 1\n'));
 const context = { registerCleanup: (_cleanup: () => Promise<void> | void) => {} };
 let charged = 0;
 const failure = new Error('filesystem budget exceeded');
 bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
  charged += bytes.length;
  if (reject) throw failure;
  return write();
 });
 const result = Promise.resolve(createMikeYqCommand().execute({command:'yq', ...createCommandArguments(['-i', '.a', '/input.yml']), cwd:'/', env:{}, fs: fs, ...context,
  signal:new AbortController().signal, stdin:{async *[Symbol.asyncIterator](){}}, stdout:{async write(){assert.fail();}}, stderr:{async write(){}}}));
 if (reject) await assert.rejects(result, error => error === failure);
 else assert.equal((await result).exitCode, 0);
 assert.equal(charged, 2);
 assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.yml')), reject ? 'a: 1\n' : '1\n');
 assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)), ['input.yml']);
});
