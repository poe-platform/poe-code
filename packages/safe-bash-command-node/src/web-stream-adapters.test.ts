import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source: string, fs: FuseFileSystem) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand().execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  return stdout;
}

test('Readable.toWeb preserves virtual file bytes and releases its file handle', async () => {
  const memory = createMemoryFuseFileSystem(); let released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'release') return async (...args: Parameters<FuseFileSystem['release']>) => { released++; return target.release(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(memory, '/input', Uint8Array.of(0, 255, 128, 65));
    const stdout = await run(`
      const source=require('fs').createReadStream('/input',{highWaterMark:1});
      const web=require('stream').Readable.toWeb(source),reader=web.getReader(),chunks=[];
      while(true){const {value,done}=await reader.read();if(done)break;
        if(!(value instanceof Uint8Array)||Buffer.isBuffer(value))throw new Error('Web byte ownership');chunks.push(value);}
      console.log(Buffer.concat(chunks).toString('hex'),source.closed,source.listenerCount('data'));
    `, fs);
    assert.equal(stdout, '00ff8041 true 0\n'); assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('Readable.toWeb applies backpressure and copies byte buffers but preserves object identity', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Readable}=require('stream'),a=require('assert/strict');let reads=0;
      const input=new Readable({highWaterMark:1,read(){this.push(Buffer.from([++reads]));}});
      const reader=Readable.toWeb(input).getReader();await new Promise(resolve=>setImmediate(resolve));
      const before=reads;await new Promise(resolve=>setImmediate(resolve));a.equal(reads,before);a.ok(before<=2);
      const first=await reader.read();a.equal(first.value[0],1);await reader.cancel();
      await new Promise(resolve=>setImmediate(resolve));a.ok(input.destroyed);a.equal(input.listenerCount('data'),0);
      const bytes=Buffer.from([7]),source=new Readable({read(){}}),web=Readable.toWeb(source),consumer=web.getReader();
      const pending=consumer.read();source.push(bytes);const value=(await pending).value;bytes[0]=9;a.equal(value[0],7);
      value[0]=11;a.equal(bytes[0],9);await consumer.cancel();
      const object={value:42},objects=Readable.toWeb(Readable.from([object]));const objectReader=objects.getReader();
      a.equal((await objectReader.read()).value,object);a.equal((await objectReader.read()).done,true);
      const strings=new Readable({read(){this.push('café');this.push(null);}});strings.setEncoding('utf8');
      const text=Readable.toWeb(strings,{strategy:{highWaterMark:1,size:()=>1}}).getReader();
      a.equal((await text.read()).value,'café');a.equal((await text.read()).done,true);console.log('bounded owned bytes and objects');
    `, fs), 'bounded owned bytes and objects\n');
  } finally { await fs.destroy(); }
});

test('Readable.toWeb propagates source errors, premature close and cancellation without hanging', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Readable}=require('stream'),a=require('assert/strict');
      const reason=new Error('source failed'),source=new Readable({read(){this.destroy(reason);}});
      const reader=Readable.toWeb(source).getReader();
      try{await reader.read();throw new Error('lost source error');}catch(error){a.equal(error,reason);}
      const premature=new Readable({read(){this.destroy();}}),closed=Readable.toWeb(premature).getReader();
      try{await closed.read();throw new Error('lost premature close');}catch(error){a.equal(error.name,'AbortError');a.equal(error.code,'ABORT_ERR');a.equal(error.cause.code,'ERR_STREAM_PREMATURE_CLOSE');}
      for(const reason of [undefined,new Error('cancelled'),'stop']){
        let destroyed=false,received;const input=new Readable({read(){},destroy(error,callback){destroyed=true;received=error;callback(error);}});
        const reader=Readable.toWeb(input).getReader(),pending=reader.read();await reader.cancel(reason);
        a.equal((await pending).done,true);a.ok(destroyed);a.equal(received,reason===undefined?null:reason);
        await new Promise(resolve=>setImmediate(resolve));a.equal(input.listenerCount('data'),0);
      }
      const ended=Readable.from([]);for await(const _ of ended){};
      a.equal((await Readable.toWeb(ended).getReader().read()).done,true);
      const destroyed=new Readable({read(){}});destroyed.destroy();
      a.equal((await Readable.toWeb(destroyed).getReader().read()).done,true);console.log('errors and cancellation');
    `, fs), 'errors and cancellation\n');
  } finally { await fs.destroy(); }
});

test('Readable.toWeb cancellation closes virtual descriptors and missing paths reject readers', async () => {
  const memory = createMemoryFuseFileSystem(); let released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === 'release') return async (...args: Parameters<FuseFileSystem['release']>) => { released++; return target.release(...args); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(memory, '/input', new Uint8Array(10000));
    assert.equal(await run(`
      const {Readable}=require('stream'),fs=require('fs'),a=require('assert/strict');
      const input=fs.createReadStream('/input',{highWaterMark:1}),reader=Readable.toWeb(input).getReader();await reader.read();await reader.cancel();
      await new Promise(resolve=>input.closed?resolve():input.once('close',resolve));a.equal(input.fd,null);
      const missing=Readable.toWeb(fs.createReadStream('/missing')).getReader();
      try{await missing.read();throw new Error('accepted missing path');}catch(error){a.equal(error.code,'ENOENT');}
      console.log('released');
    `, fs), 'released\n'); assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('Readable.toWeb rejects invalid input and strategies without attaching listeners', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Readable,Writable}=require('stream'),a=require('assert/strict');
      for(const input of [null,undefined,{},new Writable({write(c,e,cb){cb();}})]){
        try{Readable.toWeb(input);throw new Error('accepted invalid input');}catch(error){a.equal(error.code,'ERR_INVALID_ARG_TYPE');}
      }
      for(const strategy of [{highWaterMark:-1},{size:42}]){
        const input=new Readable({read(){}});
        try{Readable.toWeb(input,{strategy});throw new Error('accepted invalid strategy');}catch(error){a.ok(error instanceof TypeError||error instanceof RangeError);}
        a.equal(input.listenerCount('data'),0);a.equal(input.listenerCount('error'),0);input.destroy();
      }
      console.log('validated');
    `, fs), 'validated\n');
  } finally { await fs.destroy(); }
});

test('Readable.toWeb handles zero-sized queues and failing queue accounting', async () => {
  const fs=createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Readable}=require('stream'),a=require('assert/strict');let index=0;
      const source=new Readable({highWaterMark:0,read(){this.push(index<4?Buffer.from([++index]):null);}});
      const reader=Readable.toWeb(source,{strategy:{highWaterMark:0}}).getReader(),bytes=[];
      for(;;){const {value,done}=await reader.read();if(done)break;bytes.push(...value);}
      a.equal(bytes.join(','),'1,2,3,4');
      const failure=new Error('size failed'),bad=new Readable({read(){this.push(Buffer.from([1]));}});
      const web=Readable.toWeb(bad,{strategy:{highWaterMark:1,size(){throw failure;}}});
      await new Promise(resolve=>setImmediate(resolve));
      try{await web.getReader().read();throw new Error('lost size failure');}catch(error){a.equal(error,failure);}
      a.ok(bad.destroyed);a.equal(bad.listenerCount('data'),0);console.log('queues settled');
    `,fs),'queues settled\n');
  } finally {await fs.destroy();}
});
