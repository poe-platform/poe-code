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

test('Writable adapters preserve bytes and finish asynchronous sinks in both directions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Readable,Writable}=require('stream'),a=require('assert/strict');
      const bytes=[new Uint8Array([0,255]),Buffer.from('café')],out=[];
      const sink=new Writable({write(chunk,encoding,callback){out.push(Buffer.from(chunk));setImmediate(callback);},
        final(callback){setImmediate(callback);}});
      const writer=Writable.toWeb(sink).getWriter();
      for(const chunk of bytes)await writer.write(chunk);await writer.close();
      console.log(Buffer.concat(out).toString('hex'),sink.writableFinished);
      const received=[];let closed=false;
      const web=new WritableStream({async write(chunk){await new Promise(resolve=>setImmediate(resolve));received.push(Buffer.from(chunk));},
        async close(){await new Promise(resolve=>setImmediate(resolve));closed=true;}});
      const node=Writable.fromWeb(web);a.ok(node instanceof Writable);
      await require('stream/promises').pipeline(Readable.from(bytes),node);
      console.log(Buffer.concat(received).toString('hex'),closed,node.writableFinished);
    `, fs), '00ff636166c3a9 true\n00ff636166c3a9 true true\n');
  } finally { await fs.destroy(); }
});

test('Writable adapters apply backpressure until asynchronous writes complete', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable}=require('stream'),a=require('assert/strict');
      let complete,writes=0,settled=false;
      const sink=new Writable({highWaterMark:1,write(chunk,encoding,callback){writes++;complete=callback;}});
      const writer=Writable.toWeb(sink).getWriter();
      const first=writer.write(Buffer.from('a')).then(()=>{settled=true;});
      const second=writer.write(Buffer.from('b'));
      await new Promise(resolve=>setImmediate(resolve));a.equal(writes,1);a.equal(settled,false);a.ok(writer.desiredSize<=0);
      complete();await first;await new Promise(resolve=>setImmediate(resolve));a.equal(writes,2);
      complete();await second;await writer.close();
      let release,callback=false;
      const node=Writable.fromWeb(new WritableStream({write(){return new Promise(resolve=>{release=resolve;});}}),{highWaterMark:1});
      a.equal(node.write(Buffer.from('a'),()=>{callback=true;}),false);
      await new Promise(resolve=>setImmediate(resolve));a.equal(callback,false);a.equal(node.writableLength,1);
      const drained=new Promise(resolve=>node.once('drain',resolve));release();await drained;a.equal(callback,true);
      node.end();await require('stream/promises').finished(node);console.log('backpressure');
    `, fs), 'backpressure\n');
  } finally { await fs.destroy(); }
});

test('Writable.toWeb propagates write, final, idle and premature-close errors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable}=require('stream'),a=require('assert/strict');
      const reason=new Error('sink failed');
      for(const stage of ['write','final','idle','premature']){
        const node=new Writable({highWaterMark:1,
          write(chunk,encoding,callback){if(stage==='premature')this.destroy();else setImmediate(()=>callback(stage==='write'?reason:null));},
          final(callback){setImmediate(()=>callback(stage==='final'?reason:null));}});
        const writer=Writable.toWeb(node).getWriter(),closed=writer.closed.catch(error=>error);
        let failed;
        try{if(stage==='idle')node.destroy(reason);else {await writer.write(Buffer.from('a'));await writer.close();}}
        catch(error){failed=error;}
        const error=await closed;
        if(stage==='premature'){a.equal(error.code,'ABORT_ERR');a.equal(error.cause.code,'ERR_STREAM_PREMATURE_CLOSE');}
        else a.equal(error,reason);
        if(stage!=='idle')a.equal(failed,error);
        a.equal(node.listenerCount('drain'),0);
      }
      console.log('sink errors');
    `, fs), 'sink errors\n');
  } finally { await fs.destroy(); }
});

test('Writable.toWeb abort destroys the Node sink and completed sinks stay closed', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable}=require('stream'),a=require('assert/strict');
      for(const reason of [undefined,new Error('abort'),'stop']){
        let received;const node=new Writable({write(c,e,cb){cb();},destroy(error,callback){received=error;setImmediate(()=>callback(error));}});
        const writer=Writable.toWeb(node).getWriter();const closed=writer.closed.catch(error=>error);
        await writer.abort(reason);a.ok(node.destroyed);a.equal(received,reason===undefined?null:reason);await closed;
        await new Promise(resolve=>setImmediate(resolve));a.equal(node.listenerCount('drain'),0);
      }
      for(const ended of [false,true]){
        const node=new Writable({write(c,e,cb){cb();}});if(ended){node.end();await require('stream/promises').finished(node);}else node.destroy();
        const writer=Writable.toWeb(node).getWriter();await writer.closed;
        await a.rejects(writer.write(Buffer.from('a')),TypeError);
      }
      console.log('aborted and closed');
    `, fs), 'aborted and closed\n');
  } finally { await fs.destroy(); }
});

test('Writable.fromWeb propagates sink failures and Node destruction to the Web sink', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable}=require('stream'),{finished}=require('stream/promises'),a=require('assert/strict');
      for(const stage of ['write','close','idle']){
        const reason=new Error(stage);let controller;
        const web=new WritableStream({start(value){controller=value;},write(){if(stage==='write')return Promise.reject(reason);},
          close(){if(stage==='close')return Promise.reject(reason);}});
        const node=Writable.fromWeb(web),done=finished(node).catch(error=>error);
        if(stage==='idle')controller.error(reason);else node.end(Buffer.from('a'));
        a.equal(await done,reason);a.ok(node.destroyed);
      }
      for(const reason of [undefined,new Error('destroy')]){
        let aborted,closed=false;
        const web=new WritableStream({abort(error){aborted=error;},close(){closed=true;}});
        const node=Writable.fromWeb(web),done=finished(node).catch(error=>error);node.destroy(reason);await done;
        a.equal(aborted,reason);a.equal(closed,reason===undefined);
      }
      const controller=new AbortController();let aborted;
      const node=Writable.fromWeb(new WritableStream({abort(reason){aborted=reason;}}),{signal:controller.signal});
      const done=finished(node).catch(error=>error);controller.abort();const error=await done;
      a.equal(error.code,'ABORT_ERR');a.equal(aborted,error);console.log('web errors and abort');
    `, fs), 'web errors and abort\n');
  } finally { await fs.destroy(); }
});

test('Writable adapters preserve object mode, string options and reject invalid streams', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable,Readable}=require('stream'),a=require('assert/strict');
      const object={value:42};let received;
      const writer=Writable.toWeb(new Writable({objectMode:true,write(chunk,encoding,callback){received=chunk;callback();}})).getWriter();
      await writer.write(object);await writer.close();a.equal(received,object);
      for(const options of [{objectMode:true},{decodeStrings:false},{decodeStrings:true}]){
        const node=Writable.fromWeb(new WritableStream({write(chunk){received=chunk;}}),options);
        const value=options.objectMode?object:'café';node.end(value);await require('stream/promises').finished(node);
        if(options.decodeStrings)a.equal(Buffer.from(received).toString(),'café');else a.equal(received,value);
      }
      for(const value of [null,undefined,{},new Readable({read(){}})])a.throws(()=>Writable.toWeb(value),{code:'ERR_INVALID_ARG_TYPE'});
      for(const value of [null,undefined,{},new Writable({write(c,e,cb){cb();}})])a.throws(()=>Writable.fromWeb(value),{code:'ERR_INVALID_ARG_TYPE'});
      const locked=new WritableStream(),lock=locked.getWriter();a.throws(()=>Writable.fromWeb(locked),TypeError);lock.releaseLock();
      for(const options of [null,[],{objectMode:1},{decodeStrings:1},{highWaterMark:-1}]){
        const web=new WritableStream();a.throws(()=>Writable.fromWeb(web,options));a.equal(web.locked,false);
      }
      console.log('options and validation');
    `, fs), 'options and validation\n');
  } finally { await fs.destroy(); }
});

test('Writable adapters detect externally closed sinks and finish the writable half of Duplex streams', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.equal(await run(`
      const {Writable,Duplex}=require('stream'),{finished}=require('stream/promises'),a=require('assert/strict');
      const node=new Writable({write(c,e,cb){cb();}}),writer=Writable.toWeb(node).getWriter();
      const closed=writer.closed.catch(error=>error);node.end();a.equal((await closed).code,'ABORT_ERR');
      const web=new WritableStream();await web.close();
      a.equal((await finished(Writable.fromWeb(web)).catch(error=>error)).code,'ERR_STREAM_PREMATURE_CLOSE');
      const duplex=new Duplex({read(){},write(c,e,cb){setImmediate(cb);}});
      const output=Writable.toWeb(duplex).getWriter();await output.write(Buffer.from('a'));await output.close();
      a.equal(duplex.writableFinished,true);a.equal(duplex.readableEnded,false);duplex.destroy();
      console.log('external close and duplex');
    `, fs), 'external close and duplex\n');
  } finally { await fs.destroy(); }
});
