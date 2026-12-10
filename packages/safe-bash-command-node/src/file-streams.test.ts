import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile, renameFusePath, scopeFuseFileSystem, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs: FuseFileSystem, source: string, options?: NodeCommandsOptions, signal = new AbortController().signal) {
  let stdout = '', stderr = '';
  const result = await createNodeCommand(options).execute({
    command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {}, signal,
    stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test('file streams pipe binary data through the shared filesystem with bounded chunks', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = Uint8Array.from({length: 140000}, (_, i) => i % 256);
    await writeFuseFile(fs, '/input', bytes);
    const result = await run(fs, `
      import {createReadStream,createWriteStream,ReadStream,WriteStream} from 'node:fs';
      import {pipeline} from 'node:stream/promises';
      const input=createReadStream('/input',{highWaterMark:100000});
      const output=createWriteStream('/output',{highWaterMark:1});
      const events=[];let largest=0;
      input.on('open',()=>events.push('open'));input.on('ready',()=>events.push('ready'));
      input.on('data',chunk=>{largest=Math.max(largest,chunk.length);events.push('data');});
      await pipeline(input,output);
      console.log(input instanceof ReadStream,output instanceof WriteStream);
      console.log(input.bytesRead,output.bytesWritten,largest<=65536,input.closed,output.closed);
      console.log(events.slice(0,3).join(','));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true true\n140000 140000 true true true\nopen,ready,data\n');
    assert.deepEqual(await readFuseFile(fs, '/output'), bytes);
  } finally { await fs.destroy(); }
});

test('file stream ranges are inclusive and decode Unicode across byte chunks', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new TextEncoder().encode('xcafé 😀z'));
    const result = await run(fs, `
      const fs=require('fs');let text='';
      const input=fs.createReadStream('/input',{start:1,end:10,encoding:'utf8',highWaterMark:1});
      for await(const chunk of input)text+=chunk;
      console.log(text,input.bytesRead);
      let count=0;for await(const chunk of fs.createReadStream('/input',{start:100}))count+=chunk.length;
      console.log(count);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'café 😀 10\n0\n');
  } finally { await fs.destroy(); }
});

test('file streams honor append, exclusive creation and positional overwrites', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/file', new TextEncoder().encode('abc'));
    const result = await run(fs, `
      const fs=require('fs'),{finished}=require('stream/promises');
      const append=fs.createWriteStream('/file',{flags:'a'});append.end('dé');await finished(append);
      const overwrite=fs.createWriteStream('/file',{flags:'r+',start:1});overwrite.end('X');await finished(overwrite);
      const exclusive=fs.createWriteStream('/file',{flags:'wx'});
      exclusive.end('wrong');try{await finished(exclusive);}catch(error){console.log(error.code);}
      console.log(fs.readFileSync('/file','utf8'));
      const empty=fs.createWriteStream('/empty');empty.end();await finished(empty);
      console.log(fs.statSync('/empty').size);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'EEXIST\naXcdé\n0\n');
  } finally { await fs.destroy(); }
});

test('write streams honor defaultEncoding, explicit write encodings and encoding precedence', async () => {
  const fs=createMemoryFuseFileSystem();
  try {
    const result=await run(fs, `
      const fs=require('fs'),{finished}=require('stream/promises');
      const cases=[['latin',{defaultEncoding:'latin1'}],['binary',{defaultEncoding:'binary'}],
        ['wide',{defaultEncoding:'utf16le'}],['override',{defaultEncoding:'latin1',encoding:'utf8'}]];
      for(const [name,options]of cases){const stream=fs.createWriteStream('/'+name,options);const done=finished(stream);stream.end('café');await done;}
      const mixed=fs.createWriteStream('/mixed',{defaultEncoding:'latin1'}),done=finished(mixed);
      mixed.write('é');mixed.write('é','utf8');mixed.end(Buffer.from([255]));await done;
      for(const [name]of cases)console.log(name,fs.readFileSync('/'+name).toString('hex'));
      console.log('mixed',fs.readFileSync('/mixed').toString('hex'));
      try{fs.createWriteStream('/invalid',{defaultEncoding:'bogus'});throw new Error('invalid encoding accepted');}catch(error){if(error.message==='invalid encoding accepted')throw error;}
      console.log(fs.existsSync('/invalid'));
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'latin 636166e9\nbinary 636166e9\nwide 630061006600e900\noverride 636166c3a9\nmixed e9c3a9ff\nfalse\n');
  } finally {await fs.destroy();}
});

test('file stream construction rejects unsupported options before file effects', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, `
      const fs=require('fs');
      for(const options of [{fd:1},{fs:{}},{autoClose:false},{start:-1},{flags:'bad'}]){
        try{fs.createWriteStream('/untouched',options);}catch(error){console.log(error.name);}
      }
      try{fs.createReadStream('/input',{start:3,end:1});}catch(error){console.log(error.name);}
      console.log(fs.existsSync('/untouched'));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'TypeError\nTypeError\nTypeError\nRangeError\nTypeError\nRangeError\nfalse\n');
  } finally { await fs.destroy(); }
});

test('missing files and unreadable directories fail through stream errors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, `
      const fs=require('fs');
      for(const path of ['/missing','/']){
        try{for await(const chunk of fs.createReadStream(path))void chunk;}
        catch(error){console.log(error.code);}
      }
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'ENOENT\nEISDIR\n');
  } finally { await fs.destroy(); }
});

test('file stream byte limits remain fatal when the guest catches pipeline errors', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new Uint8Array(65));
    const read = await run(fs, `
      try{for await(const chunk of require('fs').createReadStream('/input',{highWaterMark:32}))void chunk;}catch{}
    `, {limits:{fileBytes:64}});
    assert.equal(read.exitCode, 1);
    assert.match(read.stderr, /file limit exceeded/);
    const write = await run(fs, `
      const output=require('fs').createWriteStream('/output');
      output.end(new Uint8Array(65));try{await require('stream/promises').finished(output);}catch{}
    `, {limits:{fileBytes:64}});
    assert.equal(write.exitCode, 1);
    assert.match(write.stderr, /file limit exceeded/);
  } finally { await fs.destroy(); }
});

test('file streams release their handles on early return and unconsumed input', async () => {
  const memory = createMemoryFuseFileSystem();
  let opened = 0, released = 0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='open')return async (...args: Parameters<FuseFileSystem['open']>)=>{const handle=await target.open(...args);opened++;return handle;};
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await writeFuseFile(memory, '/input', new Uint8Array(100));
    const result = await run(fs, `
      const fs=require('fs');
      for await(const chunk of fs.createReadStream('/input',{highWaterMark:1})){console.log(chunk.length);break;}
      fs.createReadStream('/input');
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '1\n');
    assert.equal(opened, 2);
    assert.equal(released, opened);
  } finally { await memory.destroy(); }
});

test('file stream handles remain pinned when their pathname is replaced', async () => {
  const memory = createMemoryFuseFileSystem();
  let replaced = false;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='read')return async (...args: Parameters<FuseFileSystem['read']>)=>{
      const bytes=await target.read(...args);
      if(!replaced){replaced=true;await renameFusePath(memory,'/input','/moved');await writeFuseFile(memory,'/input',new TextEncoder().encode('replacement'));}
      return bytes;
    };
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await writeFuseFile(memory, '/input', new TextEncoder().encode('original'));
    const result = await run(fs, `
      let text='';for await(const chunk of require('fs').createReadStream('/input',{highWaterMark:2,encoding:'utf8'}))text+=chunk;
      console.log(text);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'original\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/input')), 'replacement');
  } finally { await memory.destroy(); }
});

test('file streams retry short writes and report settled byte counts', async () => {
  const memory = createMemoryFuseFileSystem();
  let writes=0, released=0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='write')return async (ino: Parameters<NonNullable<FuseFileSystem['write']>>[0],fh: Parameters<NonNullable<FuseFileSystem['write']>>[1],offset: bigint,bytes: Uint8Array,options: Parameters<NonNullable<FuseFileSystem['write']>>[4])=>{
      writes++;return target.write!(ino,fh,offset,bytes.subarray(0,2),options);
    };
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result = await run(fs, `
      const output=require('fs').createWriteStream('/output');output.end('abcdef');
      await require('stream/promises').finished(output);console.log(output.bytesWritten);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '6\n');
    assert.equal(writes, 3);
    assert.equal(released, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/output')), 'abcdef');
  } finally { await memory.destroy(); }
});

test('caller cancellation releases a file stream blocked inside a filesystem read', async () => {
  const memory = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error('cancel stream read');
  let released=0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='read')return async (...args: Parameters<FuseFileSystem['read']>)=>{
      const signal=args[4]!.signal!;
      return new Promise<Uint8Array>((_resolve,reject)=>{
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
        controller.abort(reason);
      });
    };
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;await target.release(...args);throw new Error('secondary cleanup error');};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await writeFuseFile(memory, '/input', new Uint8Array([1]));
    await assert.rejects(run(fs, `for await(const chunk of require('fs').createReadStream('/input'))void chunk;`, undefined, controller.signal),error=>error===reason);
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('file stream finalization reports flush failure and still releases the handle', async () => {
  const memory = createMemoryFuseFileSystem();
  let released=0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='flush')return async ()=>{throw new Error('flush failed');};
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;await target.release(...args);throw new Error('release failed');};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result = await run(fs, `
      const output=require('fs').createWriteStream('/output');output.end('data');
      try{await require('stream/promises').finished(output);}catch(error){console.log(error.message);}
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'flush failed\n');
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('unclosed output streams flush on successful invocation cleanup', async () => {
  const memory = createMemoryFuseFileSystem();
  let flushed=0,released=0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='flush')return async (...args: Parameters<NonNullable<FuseFileSystem['flush']>>)=>{flushed++;return target.flush?.(...args);};
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result = await run(fs, `require('fs').createWriteStream('/output').write('data');`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(flushed, 1);
    assert.equal(released, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/output')), 'data');
  } finally { await memory.destroy(); }
});

test('invocation cleanup preserves a flush failure when release also fails', async () => {
  const memory = createMemoryFuseFileSystem();
  const primary=new Error('flush failed'), secondary=new Error('release failed');
  let released=0;
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='flush')return async ()=>{throw primary;};
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{released++;await target.release(...args);throw secondary;};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await assert.rejects(run(fs, `require('fs').createWriteStream('/output').write('data');`),error=>error===primary);
    assert.equal(released, 1);
  } finally { await memory.destroy(); }
});

test('caller cancellation during final handle release prevents a successful return', async () => {
  const memory = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason=new Error('cancel during release');
  const fs = new Proxy(memory, {get(target, property) {
    if(property==='release')return async (...args: Parameters<FuseFileSystem['release']>)=>{await target.release(...args);controller.abort(reason);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await assert.rejects(run(fs, `require('fs').createWriteStream('/output').write('data');`, undefined, controller.signal),error=>error===reason);
  } finally { await memory.destroy(); }
});

test('closing a writable file stream drains queued writes before invoking its callback', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, `
      const fs=require('fs'),output=fs.createWriteStream('/output');
      output.write('café ');output.write('😀');
      await new Promise((resolve,reject)=>output.close(error=>error?reject(error):resolve()));
      console.log(output.closed,output.bytesWritten,fs.readFileSync('/output','utf8'));
      await new Promise((resolve,reject)=>output.close(error=>error?reject(error):resolve()));
      console.log('closed twice');
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true 10 café 😀\nclosed twice\n');
  } finally { await fs.destroy(); }
});

test('an already aborted file stream has no create or truncate effects', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/existing', new TextEncoder().encode('keep'));
    const result = await run(fs, `
      const fs=require('fs'),{finished}=require('stream/promises');
      for(const path of ['/existing','/new']){
        const stream=fs.createWriteStream(path,{signal:AbortSignal.abort()});
        try{await finished(stream);}catch(error){console.log(error.name);}
      }
      console.log(fs.readFileSync('/existing','utf8'),fs.existsSync('/new'));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'AbortError\nAbortError\nkeep false\n');
  } finally { await fs.destroy(); }
});

test('file streams preserve the configured filesystem creation mode unless explicitly supplied', async () => {
  const memory=createMemoryFuseFileSystem();
  const fs=scopeFuseFileSystem(memory,()=>{},new AbortController().signal,{creationMask:0o077});
  try {
    const result=await run(fs, `
      const fs=require('fs'),{finished}=require('stream/promises');
      const defaults=fs.createWriteStream('/defaults');defaults.end();await finished(defaults);
      const explicit=fs.createWriteStream('/explicit',{mode:0o640});explicit.end();await finished(explicit);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal((await statFusePath(memory,'/defaults')).mode! & 0o777,0o600);
    assert.equal((await statFusePath(memory,'/explicit')).mode! & 0o777,0o640);
  }finally{await fs.destroy();await memory.destroy();}
});

test('the invocation deadline remains active while an unclosed output stream flushes', async context => {
  const memory=createMemoryFuseFileSystem();
  let flushed=false;
  const schedule=setTimeout,cancel=clearTimeout;
  let deadline: ReturnType<typeof setTimeout> | undefined, cleared=false;
  let expire: (()=>void) | undefined;
  context.mock.method(globalThis,'setTimeout',(...args: Parameters<typeof setTimeout>)=>{
    const handle=schedule(...args);
    if(args[1]===5000){deadline=handle;expire=()=>{if(!cleared)args[0](...args.slice(2));};}
    return handle;
  });
  context.mock.method(globalThis,'clearTimeout',(...args: Parameters<typeof clearTimeout>)=>{
    if(args[0]===deadline)cleared=true;
    cancel(...args);
  });
  const fs=new Proxy(memory,{get(target,property){
    if(property==='flush')return async (...args: Parameters<NonNullable<FuseFileSystem['flush']>>)=>{
      flushed=true;assert.ok(expire);expire();args[2]!.signal!.throwIfAborted();
    };
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await assert.rejects(run(fs, `require('fs').createWriteStream('/output').write('data');`, {limits:{timeoutMs:5000}}),/Node execution deadline exceeded/);
    assert.equal(flushed,true);
  }finally{context.mock.restoreAll();await memory.destroy();}
});

test('function-style filesystem stream subclasses initialize the original receiver', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new TextEncoder().encode('file-backed café 😀'));
    const result = await run(fs, `
      const fs=require('fs'),{inherits}=require('util'),{pipeline}=require('stream/promises');
      function Read(path,options){fs.ReadStream.call(this,path,options);this.custom=true;}
      function Write(path,options){fs.WriteStream.apply(this,[path,options]);this.custom=true;}
      inherits(Read,fs.ReadStream);inherits(Write,fs.WriteStream);
      const input=new Read('/input',{highWaterMark:3}),output=new Write('/output',{highWaterMark:2});
      if(!(input instanceof fs.ReadStream)||!(output instanceof fs.WriteStream)||!input.custom||!output.custom)throw new Error('subclass receiver changed');
      const events=[];input.on('open',()=>events.push('read'));output.on('open',()=>events.push('write'));
      await pipeline(input,output);
      console.log(fs.readFileSync('/output','utf8'),input.bytesRead,output.bytesWritten,events.sort().join(','));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'file-backed café 😀 22 22 read,write\n');
  } finally { await fs.destroy(); }
});

test('filesystem stream constructors are callable and retain normal stream lifecycle', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new TextEncoder().encode('callable'));
    const result = await run(fs, `
      const fs=require('fs');
      const input=fs.ReadStream('/input'),output=fs.WriteStream('/output');
      await require('stream/promises').pipeline(input,output);
      console.log(input instanceof fs.ReadStream,output instanceof fs.WriteStream,input.closed,output.closed,fs.readFileSync('/output','utf8'));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true true true true callable\n');
  } finally { await fs.destroy(); }
});

test('file stream constructors preserve class-style inheritance and base static methods', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input', new TextEncoder().encode('class streams'));
    const result = await run(fs, `
      const fs=require('fs'),stream=require('stream');
      if(Object.getPrototypeOf(fs.ReadStream)!==stream.Readable || fs.ReadStream.from!==stream.Readable.from || Object.getPrototypeOf(fs.WriteStream)!==stream.Writable)throw new Error('static inheritance changed');
      class Read extends fs.ReadStream { _read(size){this.calls=(this.calls||0)+1;super._read(size);} }
      class Write extends fs.WriteStream { _write(chunk,encoding,callback){this.calls=(this.calls||0)+1;super._write(chunk,encoding,callback);} }
      const input=new Read('/input',{highWaterMark:3}),output=new Write('/output');
      await require('stream/promises').pipeline(input,output);
      console.log(input.calls>1,output.calls>1,input instanceof Read,output instanceof Write,fs.readFileSync('/output','utf8'));
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'true true true true class streams\n');
  } finally { await fs.destroy(); }
});
