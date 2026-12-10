import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(fs: FuseFileSystem, source: string, options?: NodeCommandsOptions, signal = new AbortController().signal) {
  let stdout='',stderr='';
  const result=await createNodeCommand(options).execute({
    command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal,stdin:toByteSource(''),
    stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
  });
  return {...result,stdout,stderr};
}

test('descriptor metadata observes the retained file after unlink and replacement',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    const result=await run(fs,`
      import {fstatSync,fstat} from 'node:fs';const fs=require('fs');
      fs.writeFileSync('/file','original');const fd=fs.openSync('/file','r+');
      fs.unlinkSync('/file');fs.writeFileSync('/file','new');
      const stat=fstatSync(fd);console.log(stat instanceof fs.Stats,stat.isFile(),stat.size,fs.statSync('/file').size);
      fs.writeSync(fd,'longer original',0);
      let synchronous=true;const done=new Promise((resolve,reject)=>fstat(fd,(error,stat)=>{
        if(error)return reject(error);if(synchronous)throw new Error('synchronous callback');console.log(stat.size,stat instanceof fs.Stats);resolve();
      }));synchronous=false;await done;fs.closeSync(fd);
      try{fstatSync(fd);}catch(error){console.log(error.code);}
      await new Promise(resolve=>fstat(fd,error=>{console.log(error.code);resolve();}));
      if('fstat' in fs.promises)throw new Error('invented promise API');
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'true true 8 3\n15 true\nEBADF\nEBADF\n');
  } finally {await fs.destroy();}
});

test('callback reads preserve view identity, byte offsets, EOF and implicit versus explicit cursors',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs,'/file',Uint8Array.from([0,1,2,3,4,5,6,7]));
    const result=await run(fs,`
      const fs=require('fs'),a=require('assert/strict'),fd=fs.openSync('/file');
      const backing=new Uint8Array(12).fill(255),view=new DataView(backing.buffer,2,8);
      const read=(buffer,offset,length,position)=>new Promise((resolve,reject)=>{
        let synchronous=true;fs.read(fd,buffer,offset,length,position,(error,count,returned)=>{
          if(error)return reject(error);a.equal(synchronous,false);a.equal(returned,buffer);resolve(count);
        });synchronous=false;
      });
      a.equal(await read(view,1,3,2),3);a.equal(backing.join(','),'255,255,255,2,3,4,255,255,255,255,255,255');
      const buffer=Buffer.alloc(4);a.equal(await read(buffer,0,2,null),2);a.equal(buffer.subarray(0,2).toString('hex'),'0001');
      a.equal(await read(buffer,0,1,undefined),1);a.equal(buffer[0],2);
      a.equal(await read(buffer,4,0,0),0);a.equal(await read(buffer,0,4,7),1);a.equal(buffer[0],7);
      a.equal(await read(buffer,0,1,100),0);a.equal(await read(buffer,0,1,null),1);a.equal(buffer[0],3);
      fs.closeSync(fd);console.log('view identity and cursors');
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'view identity and cursors\n');
  } finally {await fs.destroy();}
});

test('descriptor callback validation is synchronous and filesystem errors are deferred',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    const result=await run(fs,`
      const fs=require('fs'),a=require('assert/strict'),buffer=Buffer.alloc(3);
      for(const operation of [()=>fs.fstat('1',()=>{}),()=>fs.fstat(-1,()=>{}),()=>fs.fstat(4),()=>fs.fstat(4,{bigint:true},()=>{}),
        ()=>fs.fstatSync(4,{throwIfNoEntry:false}),()=>fs.read(4,buffer,0,1,0),()=>fs.read(-1,buffer,0,1,0,()=>{}),
        ()=>fs.read(4,buffer,-1,1,0,()=>{}),()=>fs.read(4,buffer,0,4,0,()=>{}),()=>fs.read(4,buffer,0,1,-1,()=>{}),
        ()=>fs.read(4,{},0,1,0,()=>{})]){
        try{operation();throw new Error('accepted invalid argument');}catch(error){a.ok(error instanceof TypeError||error instanceof RangeError);}
      }
      let synchronous=true;
      const done=new Promise(resolve=>fs.read(999,buffer,0,1,0,(error,bytes,returned)=>{
        a.equal(synchronous,false);a.equal(error.code,'EBADF');a.equal(bytes,0);a.equal(returned,buffer);resolve();
      }));synchronous=false;await done;console.log('validated and deferred');
    `);
    assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'validated and deferred\n');
  } finally {await fs.destroy();}
});

test('descriptor callback exceptions and rejections fail once and release handles',async()=>{
  for(const method of ['fstat','read'])for(const async of ['', 'async ']){
    const memory=createMemoryFuseFileSystem();let released=0;
    const fs=new Proxy(memory,{get(target,key){
      if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    try {
      await writeFuseFile(memory,'/file',Uint8Array.of(1));
      const result=await run(fs,`const fs=require('fs'),fd=fs.openSync('/file');fs.${method}(fd,${method==='read'?'Buffer.alloc(1),0,1,0,':''}${async}()=>{throw new Error('descriptor callback failed');});`);
      assert.equal(result.exitCode,1);assert.match(result.stderr,/descriptor callback failed/);assert.equal(released,1);
    } finally {await memory.destroy();}
  }
});

test('callback reads cannot suppress the file budget and still release their descriptor',async()=>{
  const memory=createMemoryFuseFileSystem();let released=0;
  const fs=new Proxy(memory,{get(target,key){
    if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await writeFuseFile(memory,'/file',new Uint8Array(10));
    const result=await run(fs,`const fs=require('fs');await new Promise(resolve=>fs.read(fs.openSync('/file'),Buffer.alloc(10),0,10,0,()=>resolve()));`,{limits:{fileBytes:4}});
    assert.equal(result.exitCode,1);assert.match(result.stderr,/file limit exceeded/);assert.equal(released,1);
  } finally {await memory.destroy();}
});

test('cancellation during descriptor callbacks keeps the caller reason and releases retained handles',async()=>{
  for(const method of ['fstat','read']){
    const memory=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel '+method);
    let armed=false,released=0;
    const fs=new Proxy(memory,{get(target,key){
      if(key==='getattr'&&method==='fstat')return async(...args:Parameters<FuseFileSystem['getattr']>)=>{
        if(armed){controller.abort(reason);throw reason;}return target.getattr(...args);
      };
      if(key==='read'&&method==='read')return async()=>{controller.abort(reason);throw reason;};
      if(key==='release')return async(...args:Parameters<FuseFileSystem['release']>)=>{released++;return target.release(...args);};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    try {
      await writeFuseFile(memory,'/file',Uint8Array.of(1));
      await assert.rejects(async()=>createNodeCommand().execute({
        command:'node',args:['-e',`const fs=require('fs'),fd=fs.openSync('/file');console.log('ready');fs.${method}(fd,${method==='read'?'Buffer.alloc(1),0,1,0,':''}()=>{});`],
        fs,cwd:'/',env:{},signal:controller.signal,stdin:toByteSource(''),stdout:{async write(){armed=true;}},
        stderr:{async write(){assert.fail('caller cancellation must not become a diagnostic');}},
      }),error=>error===reason);
      assert.equal(released,1);
    } finally {await memory.destroy();}
  }
});
