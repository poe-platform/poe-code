import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuickJSAsyncContext } from 'quickjs-emscripten-core';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs:FuseFileSystem,source:string,options?:NodeCommandsOptions,signal=new AbortController().signal){
  let stdout='',stderr='';
  const result=await createNodeCommand(options).execute({
    command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal,
    stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
    stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
  });
  return {...result,stdout,stderr};
}

test('synchronous descriptors write strings, read into views and preserve implicit versus explicit positions',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    const result=await run(fs,`
      import {openSync,writeSync,readSync,closeSync} from 'node:fs';
      const fd=openSync('/output','w+');
      console.log(writeSync(fd,'café 😀',undefined,'utf8'));
      const buffer=Buffer.alloc(14,127);
      console.log(readSync(fd,buffer,2,10,0),buffer.toString('hex'));
      console.log(readSync(fd,buffer,0,1,null));
      console.log(writeSync(fd,'!'));
      closeSync(fd);
      try{readSync(fd,buffer,0,1,0);}catch(error){console.log(error.code);}
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'10\n10 7f7f636166c3a920f09f98807f7f\n0\n1\nEBADF\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/output')),'café 😀!');
  }finally{await fs.destroy();}
});

test('append without a position receipt refuses implicit reads but permits explicit reads',async()=>{
  const memory=createMemoryFuseFileSystem();
  const fs=new Proxy(memory,{get(target,property){
    if(property==='append')return async (...args:Parameters<NonNullable<FuseFileSystem['append']>>)=>({count:(await target.append!(...args)).count});
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await writeFuseFile(memory,'/input',new TextEncoder().encode('abc'));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','a+'),buffer=Buffer.alloc(4);
      fs.writeSync(fd,'X');
      try{fs.readSync(fd,buffer);}catch(error){console.log(error.code);}
      console.log(fs.readSync(fd,buffer,0,4,0),buffer.toString());
      fs.writeSync(fd,'Y');fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'ESPIPE\n4 abcX\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(memory,'/input')),'abcXY');
  }finally{await memory.destroy();}
});

test('descriptor range validation precedes file effects and empty transfers preserve the cursor',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('abc'));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','r+'),buffer=Buffer.alloc(3);
      for(const operation of [()=>fs.readSync(fd,buffer,-1,1),()=>fs.readSync(fd,buffer,0,4),
        ()=>fs.readSync(fd,buffer,0,1,-1),()=>fs.writeSync(fd,buffer,0,1,NaN),
        ()=>fs.writeSync(fd,buffer,4,0),()=>fs.openSync('/input','w',-1)]){
        let failed=false;try{operation();}catch(error){failed=true;}
        if(!failed)throw new Error('invalid input accepted');
      }
      console.log(fs.readSync(fd,buffer,3,0,2),fs.writeSync(fd,buffer,3,0,2));
      fs.readSync(fd,buffer,0,1);console.log(buffer.subarray(0,1).toString());fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'0 0\na\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/input')),'abc');
  }finally{await fs.destroy();}
});

test('synchronous stdio transfers preserve binary views and share the stdin cursor',async()=>{
  const fs=createMemoryFuseFileSystem(),stdout:Uint8Array[]=[],stderr:Uint8Array[]=[];
  try{
    const result=await createNodeCommand().execute({
      command:'node',args:['-e',`
        const fs=require('fs'),buffer=Buffer.alloc(5,127);
        if(fs.readSync(0,buffer,1,2)!==2)throw new Error('stdin count');
        fs.writeSync(1,buffer,1,2);fs.writeSync(1,fs.readFileSync(0));
        fs.writeSync(2,'ff00','hex');
        for(const operation of [()=>fs.readSync(0,buffer,0,1,0),()=>fs.writeSync(1,'x',0)]){
          try{operation();throw new Error('seek accepted');}catch(error){if(error.code!=='ESPIPE')throw error;}
        }
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(Uint8Array.of(0,255,128,42)),
      stdout:{async write(bytes){stdout.push(bytes.slice());}},stderr:{async write(bytes){stderr.push(bytes.slice());}},
    });
    assert.equal(result.exitCode,0,Buffer.concat(stderr).toString());
    assert.deepEqual(Buffer.concat(stdout),Buffer.from([0,255,128,42]));
    assert.deepEqual(Buffer.concat(stderr),Buffer.from([255,0]));
  }finally{await fs.destroy();}
});

test('cancellation during synchronous descriptor reads retires the retained handle',async()=>{
  const memory=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel descriptor');
  let released=0;
  const fs=new Proxy(memory,{get(target,property){
    if(property==='read')return async (...args:Parameters<FuseFileSystem['read']>)=>{
      const signal=args[4]!.signal!;
      return new Promise<Uint8Array>((_resolve,reject)=>{
        signal.addEventListener('abort',()=>reject(signal.reason),{once:true});controller.abort(reason);
      });
    };
    if(property==='release')return async (...args:Parameters<FuseFileSystem['release']>)=>{released++;await target.release(...args);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await writeFuseFile(memory,'/input',Uint8Array.of(1));
    await assert.rejects(run(fs,`const fs=require('fs');fs.readSync(fs.openSync('/input','r'),Buffer.alloc(1));`,undefined,controller.signal),error=>error===reason);
    assert.equal(released,1);
  }finally{await memory.destroy();}
});

test('read/write positions advance only for operations using the descriptor cursor',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('abcdef'));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','r+'),buffer=Buffer.alloc(2);
      fs.readSync(fd,buffer,0,2,2);console.log(buffer.toString());
      fs.readSync(fd,buffer,0,2,null);console.log(buffer.toString());
      fs.writeSync(fd,Buffer.from('XY'),1,1,4);
      fs.writeSync(fd,'Z');
      fs.readSync(fd,buffer,0,1,null);console.log(buffer.subarray(0,1).toString());
      fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'cd\nab\nd\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/input')),'abZdYf');
  }finally{await fs.destroy();}
});

test('append descriptors use the atomic append receipt for their implicit read position',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('abc'));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','a+'),buffer=Buffer.alloc(2);
      fs.readSync(fd,buffer,0,2,null);console.log(buffer.toString());
      fs.writeSync(fd,'X',0);
      fs.readSync(fd,buffer,0,1,null);console.log(buffer.subarray(0,1).toString());
      fs.writeSync(fd,'Y');console.log(fs.readSync(fd,buffer,0,1,null));fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'ab\nc\n0\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/input')),'abcXY');
  }finally{await fs.destroy();}
});

test('synchronous descriptor transfers handle buffers larger than a stream chunk without truncation',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','w+');
      const bytes=Buffer.alloc(150000);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
      console.log(fs.writeSync(fd,bytes));
      const restored=Buffer.alloc(bytes.length);console.log(fs.readSync(fd,restored,0,restored.length,0));
      if(restored.toString('hex')!==bytes.toString('hex'))throw new Error('large descriptor transfer truncated');
      fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'150000\n150000\n');
    assert.deepEqual(await readFuseFile(fs,'/output'),Uint8Array.from({length:150000},(_,i)=>i%251));
  }finally{await fs.destroy();}
});

test('readFileSync and writeFileSync share an opened descriptor cursor and leave it open',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('abcdef'));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','r+'),head=Buffer.alloc(2);
      fs.readSync(fd,head);console.log(fs.readFileSync(fd,'utf8'));
      fs.writeFileSync(fd,'ghi');
      console.log(fs.readFileSync(fd).length);
      const all=Buffer.alloc(9);fs.readSync(fd,all,0,9,0);console.log(all.toString());fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'cdef\n0\nabcdefghi\n');
  }finally{await fs.destroy();}
});

test('writeSync returns a short write while writeFileSync retries until all bytes are written',async()=>{
  const memory=createMemoryFuseFileSystem();
  const fs=new Proxy(memory,{get(target,property){
    if(property==='write')return (...[ino,fh,position,bytes,options]:Parameters<NonNullable<FuseFileSystem['write']>>)=>target.write!(ino,fh,position,bytes.subarray(0,2),options);
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','w');
      console.log(fs.writeSync(fd,'abcdef'));
      fs.writeFileSync(fd,'cdef');fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'2\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(memory,'/output')),'abcdef');
  }finally{await memory.destroy();}
});

test('descriptor access modes, exclusive creation and closed handles fail with filesystem codes',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',Uint8Array.of(42));
    const result=await run(fs,`
      const fs=require('fs'),read=fs.openSync('/input','r'),write=fs.openSync('/output','w');
      for(const operation of [()=>fs.writeSync(read,'x'),()=>fs.readSync(write,Buffer.alloc(1)),
        ()=>fs.openSync('/input','wx'),()=>fs.openSync('/missing','r')]){
        try{operation();throw new Error('accepted invalid operation');}catch(error){console.log(error.code);}
      }
      fs.closeSync(read);fs.closeSync(write);
      try{fs.closeSync(read);}catch(error){console.log(error.code);}
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'EBADF\nEBADF\nEEXIST\nENOENT\nEBADF\n');
    assert.deepEqual(await readFuseFile(fs,'/input'),Uint8Array.of(42));
  }finally{await fs.destroy();}
});

test('descriptor view offsets refer to bytes and leave surrounding data intact',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',Uint8Array.of(0,255,128,42));
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/input','r'),storage=new Uint8Array(10).fill(127);
      const view=new DataView(storage.buffer,2,6);
      console.log(fs.readSync(fd,view,1,4,null),Buffer.from(storage).toString('hex'));
      fs.closeSync(fd);
      const output=fs.openSync('/output','w');console.log(fs.writeSync(output,view,1,4,null));fs.closeSync(output);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'4 7f7f7f00ff802a7f7f7f\n4\n');
    assert.deepEqual(await readFuseFile(fs,'/output'),Uint8Array.of(0,255,128,42));
  }finally{await fs.destroy();}
});

test('descriptor limits stay fatal when caught and unclosed files flush on successful completion',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    const saved=await run(fs,`const fs=require('fs');fs.writeSync(fs.openSync('/output','w'),'unclosed');`);
    assert.equal(saved.exitCode,0,saved.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/output')),'unclosed');
    const failed=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','r+');
      try{fs.writeSync(fd,Buffer.alloc(65));}catch{}
    `,{limits:{fileBytes:64}});
    assert.equal(failed.exitCode,1);
    assert.match(failed.stderr,/file limit exceeded/);
  }finally{await fs.destroy();}
});

test('positioned file streams do not move the descriptor cursor used by synchronous I/O',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('abcdef'));
    const result=await run(fs,`
      const fs=require('fs');
      for(const options of [{start:2,highWaterMark:2},{highWaterMark:2}]){
        const input=fs.createReadStream('/input',options);
        input.on('open',fd=>{const byte=Buffer.alloc(1);fs.readSync(fd,byte);console.log(byte.toString());});
        let data='';for await(const chunk of input)data+=chunk.toString();console.log(data);
      }
      const output=fs.createWriteStream('/input',{flags:'r+',start:2});
      output.on('open',fd=>fs.writeSync(fd,'X'));
      const finished=require('stream/promises').finished(output);output.end('YZ');await finished;
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'a\ncdef\na\nbcdef\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/input')),'XbYZef');
  }finally{await fs.destroy();}
});

test('callback open/close preserve descriptor ownership, exclusive flags, modes and asynchronous delivery',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs,'/input',new TextEncoder().encode('input'));
    const result=await run(fs,`
      import {open,close} from 'node:fs';const fs=require('fs');let synchronous=true;
      const fd=await new Promise((resolve,reject)=>{
        open('/output',fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR,0o600,(error,fd)=>{
          if(synchronous)throw new Error('synchronous open');if(error)reject(error);else resolve(fd);
        });synchronous=false;
      });
      fs.writeSync(fd,'café 😀');console.log((fs.statSync('/output').mode&0o777).toString(8));
      await new Promise((resolve,reject)=>close(fd,error=>error?reject(error):resolve()));
      close(fd,error=>console.log(error.code,error.errno===-require('os').constants.errno.EBADF));
      open('/output',fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR,(error,fd)=>console.log(error.code,fd===undefined));
      open('/input',(error,fd)=>{if(error)throw error;console.log(fs.readFileSync(fd,'utf8'));close(fd);});
      open('/input','r',(error,fd)=>{if(error)throw error;close(fd,error=>{if(error)throw error;});});
      console.log('entry');
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'600\nentry\nEBADF true\nEEXIST true\ninput\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/output')),'café 😀');
  } finally {await fs.destroy();}
});

test('invalid callback open arguments have no file effects and callback failures release retained handles',async()=>{
  const memory=createMemoryFuseFileSystem();let created=0,released=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='create')return async(...args:Parameters<NonNullable<FuseFileSystem['create']>>)=>{const entry=await target.create!(...args);created++;return entry;};
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const invalid=await run(fs,`
      const fs=require('fs');
      for(const args of [['/unused','w',null],['/unused','bogus',()=>{}],['/unused','w',-1,()=>{}]]){
        try{fs.open(...args);throw new Error('invalid arguments accepted');}catch(error){if(!(error instanceof TypeError))throw error;}
      }
      console.log(fs.existsSync('/unused'));
    `);
    assert.equal(invalid.exitCode,0,invalid.stderr);assert.equal(invalid.stdout,'false\n');assert.equal(created,0);
    const failure=await run(fs,`require('fs').open('/output','w',()=>{throw new Error('callback failed')})`);
    assert.equal(failure.exitCode,1);assert.match(failure.stderr,/callback failed/);
    assert.equal(created,1);assert.equal(released,1);
  } finally {await memory.destroy();}
});

test('cancellation during callback open releases its created handle',async()=>{
  const memory=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel open');let released=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='create')return async(...args:Parameters<NonNullable<FuseFileSystem['create']>>)=>{const entry=await target.create!(...args);controller.abort(reason);return entry;};
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await assert.rejects(()=>run(fs,`require('fs').open('/output','w',()=>{})`,undefined,controller.signal),error=>error===reason);
    assert.equal(released,1);
  } finally {await memory.destroy();}
});

test('callback close failures release once and missing callbacks surface errors',async()=>{
  const memory=createMemoryFuseFileSystem();let released=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='flush')return async()=>{throw Object.assign(new Error('flush failed'),{code:'EIO'});};
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','w');
      fs.close(fd,error=>{console.log(error.code);fs.close(fd,error=>console.log(error.code));});
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'EIO\nEBADF\n');assert.equal(released,1);
    const missing=await run(memory,`require('fs').close(99)`);assert.equal(missing.exitCode,1);assert.match(missing.stderr,/Bad file descriptor/);
  } finally {await memory.destroy();}
});

test('binary file writes bypass numeric JSON and bound each transfer with exact subarray bytes',async t=>{
  const getArrayBuffer=QuickJSAsyncContext.prototype.getArrayBuffer;
  const transfers:number[]=[];
  t.mock.method(QuickJSAsyncContext.prototype,'getArrayBuffer',function(this:QuickJSAsyncContext,...args:Parameters<typeof getArrayBuffer>){
    const view=getArrayBuffer.apply(this,args);transfers.push(view.value.length);return view;
  });
  const memory=createMemoryFuseFileSystem();
  const sizes:number[]=[];
  const fs=new Proxy(memory,{get(target,property){
    if(property==='write')return (...args:Parameters<NonNullable<FuseFileSystem['write']>>)=>{
      sizes.push(args[3].length);return target.write!(...args);
    };
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await run(fs,`
      const fs=require('fs'),storage=Buffer.alloc(131081);
      for(let i=0;i<storage.length;i++)storage[i]=i%256;
      const bytes=storage.subarray(3,131078);
      const from=Array.from;
      Array.from=function(value,...args){if(ArrayBuffer.isView(value))throw new Error('numeric byte transfer');return from(value,...args);};
      fs.writeFileSync('/path',bytes);
      const fd=fs.openSync('/fd','w');fs.writeFileSync(fd,bytes);fs.closeSync(fd);
      fs.writeFileSync('/empty',Buffer.alloc(0));
      const positioned=fs.openSync('/position','w');
      if(fs.writeSync(positioned,bytes,5,257,2)!==257)throw new Error('wrong write count');fs.closeSync(positioned);
      fs.writeFileSync('/string','café 😀','utf8');
      fs.writeFileSync('/utf16','café 😀','utf16le');
      fs.writeFileSync('/hex','00ff80','hex');
      fs.writeFileSync('/base64','AP+A','base64');
      fs.writeFileSync('/latin1','ÿé','latin1');
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'');
    const expected=Uint8Array.from({length:131075},(_,i)=>(i+3)%256);
    for(const path of ['/path','/fd'])assert.deepEqual(await readFuseFile(memory,path),expected);
    assert.equal((await readFuseFile(memory,'/empty')).length,0);
    assert.deepEqual(await readFuseFile(memory,'/position'),Uint8Array.from([0,0,...expected.subarray(5,262)]));
    assert.deepEqual(await readFuseFile(memory,'/string'),new TextEncoder().encode('café 😀'));
    assert.deepEqual(await readFuseFile(memory,'/utf16'),new Uint8Array(Buffer.from('café 😀','utf16le')));
    for(const path of ['/hex','/base64'])assert.deepEqual(await readFuseFile(memory,path),Uint8Array.of(0,255,128));
    assert.deepEqual(await readFuseFile(memory,'/latin1'),Uint8Array.of(255,233));
    assert.deepEqual(sizes.slice(0,2),[131075,131075]);
    assert.ok(transfers.length>0 && transfers.every(size=>size<=65536));
  }finally{await memory.destroy();}
});


test('file transfers release WASM views before I/O and reject quotas before copying',async t=>{
  const getArrayBuffer=QuickJSAsyncContext.prototype.getArrayBuffer;
  const views:ReturnType<typeof getArrayBuffer>[]=[];
  t.mock.method(QuickJSAsyncContext.prototype,'getArrayBuffer',function(this:QuickJSAsyncContext,...args:Parameters<typeof getArrayBuffer>){
    const view=getArrayBuffer.apply(this,args);views.push(view);return view;
  });
  const memory=createMemoryFuseFileSystem();
  const fs=new Proxy(memory,{get(target,property){
    if(property==='write')return async ()=>{
      assert.ok(views.length>0);
      assert.ok(views.every(view=>!view.alive));
      throw Object.assign(new Error('write failed'),{code:'EIO'});
    };
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const failed=await run(fs,`
      const fs=require('fs');
      try{fs.writeFileSync('/failure',Buffer.alloc(16));throw new Error('write accepted');}
      catch(error){if(error.code!=='EIO')throw error;}
    `);
    assert.equal(failed.exitCode,0,failed.stderr);
    assert.equal(views.length,1);
    views.length=0;
    const bounded=await run(fs,`require('fs').writeFileSync('/limit',Buffer.alloc(65));`,{limits:{fileBytes:64}});
    assert.equal(bounded.exitCode,1);
    assert.match(bounded.stderr,/file limit exceeded/);
    assert.equal(views.length,0);
  }finally{await memory.destroy();}
});


test('one large writeSync charges one operation and makes one backend write',async()=>{
  const memory=createMemoryFuseFileSystem(),sizes:number[]=[];
  const fs=new Proxy(memory,{get(target,key){
    if(key==='write')return (...args:Parameters<NonNullable<FuseFileSystem['write']>>)=>{
      sizes.push(args[3].length);return target.write!(...args);
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','w');
      if(fs.writeSync(fd,Buffer.alloc(1048576,97))!==1048576)throw new Error('short write');
      fs.closeSync(fd);
    `,{limits:{operations:10}});
    assert.equal(result.exitCode,0,result.stderr);
    assert.deepEqual(sizes,[1048576]);
    assert.deepEqual(await readFuseFile(memory,'/output'),new Uint8Array(1048576).fill(97));
  }finally{await memory.destroy();}
});

for(const short of [false,true])test(`large append is one request and preserves ${short?'short':'full'} receipts with another writer`,async()=>{
  const memory=createMemoryFuseFileSystem(),sizes:number[]=[];
  const fs=new Proxy(memory,{get(target,key){
    if(key==='append')return async(...[ino,fh,bytes,options]:Parameters<NonNullable<FuseFileSystem['append']>>)=>{
      sizes.push(bytes.length);
      const receipt=await target.append!(ino,fh,short?bytes.subarray(0,65537):bytes,options);
      await target.append!(ino,fh,Uint8Array.of(33),options);
      return receipt;
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const count=short?65537:131073;
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','a+');
      console.log(fs.writeSync(fd,Buffer.alloc(131073,97)));
      const marker=Buffer.alloc(1);fs.readSync(fd,marker);console.log(marker[0]);fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,`${count}\n33\n`);
    assert.deepEqual(sizes,[131073]);
    const expected=new Uint8Array(count+1).fill(97);expected[count]=33;
    assert.deepEqual(await readFuseFile(memory,'/output'),expected);
  }finally{await memory.destroy();}
});

test('zero-length writes validate descriptor access without backend I/O',async()=>{
  const memory=createMemoryFuseFileSystem();let writes=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='write'||key==='append')return ()=>{writes++;throw new Error('empty backend write');};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await writeFuseFile(memory,'/input',Uint8Array.of(1));
    const result=await run(fs,`
      const fs=require('fs'),read=fs.openSync('/input','r'),write=fs.openSync('/output','w');
      console.log(fs.writeSync(write,Buffer.alloc(0)));fs.closeSync(write);
      for(const fd of [999999,read,write]){try{fs.writeSync(fd,Buffer.alloc(0));throw new Error('accepted invalid descriptor');}
        catch(error){if(error.code!=='EBADF')throw error;}}
      fs.closeSync(read);
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'0\n');assert.equal(writes,0);
  }finally{await memory.destroy();}
});


test('write transfer reentry releases each view and handle before the next callback',async t=>{
  const getArrayBuffer=QuickJSAsyncContext.prototype.getArrayBuffer;
  const callFunction=QuickJSAsyncContext.prototype.callFunction;
  const views:ReturnType<typeof getArrayBuffer>[]=[],chunks:Parameters<typeof getArrayBuffer>[0][]=[];
  t.mock.method(QuickJSAsyncContext.prototype,'getArrayBuffer',function(this:QuickJSAsyncContext,...args:Parameters<typeof getArrayBuffer>){
    chunks.push(args[0]);const view=getArrayBuffer.apply(this,args);views.push(view);return view;
  });
  t.mock.method(QuickJSAsyncContext.prototype,'callFunction',function(this:QuickJSAsyncContext,...args:Parameters<typeof callFunction>){
    assert.ok(views.every(view=>!view.alive));assert.ok(chunks.every(chunk=>!chunk.alive));
    return callFunction.apply(this,args);
  });
  const memory=createMemoryFuseFileSystem();
  try{
    const result=await run(memory,`
      const fs=require('fs'),fd=fs.openSync('/output','w');
      const storage=Buffer.alloc(131080,97),bytes=new DataView(storage.buffer,3,131075);
      Math.min=()=>{throw new Error('guest hook during reentry');};
      fs.writeSync(fd,bytes,1,131073,2);fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(views.length,3);
    assert.ok(views.every(view=>!view.alive));assert.ok(chunks.every(chunk=>!chunk.alive));
    const expected=new Uint8Array(131075).fill(97,2);
    assert.deepEqual(await readFuseFile(memory,'/output'),expected);
  }finally{await memory.destroy();}
});

test('a detached buffer throws during synchronous transfer reentry and leaves the descriptor usable',async()=>{
  const memory=createMemoryFuseFileSystem();
  try{
    const result=await run(memory,`
      const fs=require('fs'),fd=fs.openSync('/output','w'),bytes=Buffer.alloc(65537);
      const stringify=JSON.stringify;
      JSON.stringify=value=>{JSON.stringify=stringify;bytes.buffer.transfer();return stringify(value);};
      try{fs.writeSync(fd,bytes);throw new Error('detached write succeeded');}
      catch(error){if(!(error instanceof TypeError))throw error;}
      fs.writeSync(fd,Buffer.alloc(65537,97));fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.deepEqual(await readFuseFile(memory,'/output'),new Uint8Array(65537).fill(97));
  }finally{await memory.destroy();}
});

test('cancellation between bridge copies releases resources without submitting a partial write',async t=>{
  const memory=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel transfer');
  const getArrayBuffer=QuickJSAsyncContext.prototype.getArrayBuffer;
  const views:ReturnType<typeof getArrayBuffer>[]=[];let writes=0,released=0;
  t.mock.method(QuickJSAsyncContext.prototype,'getArrayBuffer',function(this:QuickJSAsyncContext,...args:Parameters<typeof getArrayBuffer>){
    const view=getArrayBuffer.apply(this,args);views.push(view);if(views.length===2)controller.abort(reason);return view;
  });
  const fs=new Proxy(memory,{get(target,key){
    if(key==='write')return ()=>{writes++;throw new Error('unexpected backend write');};
    if(key==='release')return (...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await assert.rejects(run(fs,`const fs=require('fs');fs.writeSync(fs.openSync('/output','w'),Buffer.alloc(131073));`,undefined,controller.signal),error=>error===reason);
    assert.equal(writes,0);assert.equal(released,1);assert.equal(views.length,2);
    assert.ok(views.every(view=>!view.alive));assert.equal((await readFuseFile(memory,'/output')).length,0);
  }finally{await memory.destroy();}
});

for(const [source,expectedSize] of [
  [`fs.writeSync(fd,Buffer.alloc(65537));fs.writeSync(fd,Buffer.alloc(1),0,1,0);`,65537],
  [`fs.writeSync(fd,Buffer.alloc(65537),0,65537,1);`,0],
  [`fs.writeSync(fd,Buffer.alloc(65536));fs.closeSync(fd);fd=fs.openSync('/output','a');fs.writeSync(fd,Buffer.alloc(2));`,65536],
] as const)test('file quotas reject the whole request before bridge copies or backend changes: '+source,async t=>{
  const copy=t.mock.method(QuickJSAsyncContext.prototype,'getArrayBuffer');
  const memory=createMemoryFuseFileSystem();
  try{
    const result=await run(memory,`const fs=require('fs');let fd=fs.openSync('/output','w');try{${source}}catch{}`,{limits:{fileBytes:65537}});
    assert.equal(result.exitCode,1);assert.match(result.stderr,/file limit exceeded/);
    const size=(await readFuseFile(memory,'/output')).length;
    assert.equal(size,expectedSize);
    assert.equal(copy.mock.callCount(),size===0?0:Math.ceil(size/65536));
  }finally{await memory.destroy();}
});

test('invalid transfer lengths and failed backend writes do not advance the descriptor',async()=>{
  const memory=createMemoryFuseFileSystem();let writes=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='write')return (...args:Parameters<NonNullable<FuseFileSystem['write']>>)=>{
      if(++writes===1)throw Object.assign(new Error('write failed'),{code:'EIO'});return target.write!(...args);
    };
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await run(fs,`
      const fs=require('fs'),fd=fs.openSync('/output','w'),bytes=Buffer.alloc(65537,97),stringify=JSON.stringify;
      for(const length of [-1,0.5,Number.MAX_SAFE_INTEGER+1,65538]){
        JSON.stringify=value=>{JSON.stringify=stringify;value[1]=length;return stringify(value);};
        try{fs.writeSync(fd,bytes);throw new Error('invalid transfer succeeded');}
        catch(error){if(!(error instanceof TypeError||error instanceof RangeError))throw error;}
      }
      try{fs.writeSync(fd,bytes);}catch(error){if(error.code!=='EIO')throw error;}
      fs.writeSync(fd,bytes);fs.closeSync(fd);
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(writes,2);
    assert.deepEqual(await readFuseFile(memory,'/output'),new Uint8Array(65537).fill(97));
  }finally{await memory.destroy();}
});
