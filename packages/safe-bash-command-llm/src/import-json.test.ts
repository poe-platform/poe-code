import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import {withJsonEmbeddingEntries} from './import-json.js';
import {withJsonLinesEmbeddingEntries} from './import-json-lines.js';
import type {LlmInputSource} from './types.js';
const signal=new AbortController().signal;
test('JSON payload replay keeps large Unicode fields bounded',async()=>{
 const fs=createMemoryFuseFileSystem();let count=0;
 await withJsonEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield new TextEncoder().encode('[{"id":1,"body":"');for(let i=0;i<100;i++)yield new TextEncoder().encode('🙂'.repeat(1024));yield new TextEncoder().encode('"}]');}},async entries=>{
  for await(const entry of entries){assert.equal(entry.id,'1');const decoder=new TextDecoder('utf-8',{fatal:true});for await(const bytes of entry.input.bytes){assert.ok(bytes.length<=24576);count+=decoder.decode(bytes,{stream:true}).length;}count+=decoder.decode().length;await entry.input.dispose();}
 });
 assert.equal(count,204800);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
for(const [name,importer,text]of [['JSON',withJsonEmbeddingEntries,'[{"id":1,"body":"first"},{"id":2,"body":"second"}]'],['JSONL',withJsonLinesEmbeddingEntries,'{"id":1,"body":"first"}\n{"id":2,"body":"second"}\n']] as const){
 test(name+' early return expires its row and releases staging',async()=>{
  const fs=createMemoryFuseFileSystem();let retained:LlmInputSource|undefined;
  await importer({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield new TextEncoder().encode(text);}},async entries=>{for await(const entry of entries){retained=entry.input;break;}});
  assert.ok(retained);await assert.rejects(async()=>{for await(const bytes of retained!.bytes){void bytes;assert.fail('expired row yielded');}},{code:'EBADF'});assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 });
 test(name+' cancellation interrupts a stalled producer and releases staging',async()=>{
  const fs=createMemoryFuseFileSystem(),controller=new AbortController();let entered!:()=>void;const ready=new Promise<void>(resolve=>{entered=resolve;});
  const input:AsyncIterable<Uint8Array>={[Symbol.asyncIterator](){let started=false;return {next(){if(!started){started=true;return Promise.resolve({done:false as const,value:new TextEncoder().encode('{"id":1,"body":"')});}entered();return new Promise(()=>{});},return(){return new Promise(()=>{});}};}};
  const work=importer({fs: fs,directory:'/',signal:controller.signal,maxFileBytes:1048576,maxOpenFiles:8},input,async entries=>{for await(const entry of entries)await entry.input.dispose();});
  await ready;const reason=new Error('stop JSON input');controller.abort(reason);await assert.rejects(work,error=>error===reason);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 });
}
test('JSON IDs retain lone surrogates until the collection storage encoder consumes them',async()=>{
 const fs=createMemoryFuseFileSystem();
 await withJsonEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield new TextEncoder().encode('{"id":"\\ud800","body":"x"}');}},async entries=>{for await(const entry of entries){assert.equal(entry.id,'\ud800');await entry.input.dispose();}});
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
test('JSON content type errors retain integer versus float identity beyond Number range',async()=>{
 for(const [token,type]of [['1'+'0'.repeat(400),'int'],['1e400','float']]){
  const fs=createMemoryFuseFileSystem();
  await assert.rejects(withJsonEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield new TextEncoder().encode('{"id":1,"body":'+token+'}');}},async entries=>{for await(const entry of entries)for await(const bytes of entry.input.bytes)void bytes;}),error=>error instanceof Error&&error.message==='sequence item 0: expected str instance, '+type+' found');
  assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 }
});

for(const [name,text,expected]of [
 ['per-line BOM','\ufeff{"id":1,"body":"a"}\n\ufeff{"id":2,"body":"b"}\n',[['1','a'],['2','b']]],
 ['blank byte whitespace','\x0b\x0c\r\n{"id":1,"body":"a"}\n',[['1','a']]],
] as const){
 test('JSONL reference '+name+' survives single-byte chunks',async()=>{
  const fs=createMemoryFuseFileSystem(),actual:string[][]=[];
  await withJsonLinesEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){for(const byte of new TextEncoder().encode(text))yield Uint8Array.of(byte);}},async entries=>{
   for await(const entry of entries){let body='';for await(const bytes of entry.input.bytes)body+=new TextDecoder().decode(bytes);actual.push([entry.id,body]);}
  });
  assert.deepEqual(actual,expected);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 });
}
test('JSONL does not accept nonblank control whitespace or unwrap array rows',async()=>{
 for(const text of ['\x0b{"id":1,"body":"a"}\n','[{"id":1,"body":"a"}]\n']){
  const fs=createMemoryFuseFileSystem();let count=0;
  await assert.rejects(withJsonLinesEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield new TextEncoder().encode(text);}},async entries=>{for await(const entry of entries){count++;await entry.input.dispose();}}));
  assert.equal(count,0);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 }
});

test('nested raw-surrogate IDs use Python repr without merging code points',async()=>{
 const fs=createMemoryFuseFileSystem(),raw=[0xed,0xa0,0x80,0xed,0xb0,0x80];
 const head=new TextEncoder().encode('{"id":{"'),tail=new TextEncoder().encode('":["');
 const bytes=Uint8Array.from([...head,...raw,...tail,...raw,...new TextEncoder().encode('"]},"body":"ok"}')]);
 await withJsonEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){yield bytes;}},async entries=>{
  for await(const entry of entries){assert.equal(entry.id,"{'\\ud800\\udc00': ['\\ud800\\udc00']}");let text='';for await(const bytes of entry.input.bytes)text+=new TextDecoder().decode(bytes);assert.equal(text,'ok');}
 });
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

test('JSON payloads larger than the index file limit stream through caller storage',async()=>{
 const fs=createMemoryFuseFileSystem();let count=0;
 await withJsonEmbeddingEntries({fs: fs,directory:'/',signal,maxFileBytes:1048576,maxOpenFiles:8},{async *[Symbol.asyncIterator](){
  yield new TextEncoder().encode('[{"id":1e0,"body":"');
  const chunk=new Uint8Array(4096).fill(120);for(let index=0;index<1024;index++)yield chunk;
  yield new TextEncoder().encode('"}]');
 }},async entries=>{for await(const entry of entries){
  assert.equal(entry.id,'1.0');
  for await(const bytes of entry.input.bytes){assert.ok(bytes.length<=24576);assert.ok(bytes.every(byte=>byte===120));count+=bytes.length;}
  await entry.input.dispose();
 }});
 assert.equal(count,4194304);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
