import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile, scopeFuseFileSystem, statFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(fs:FuseFileSystem,source:string){
  let stdout='',stderr='';
  const result=await createNodeCommand().execute({
    command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
    stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
    stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
  });
  return {...result,stdout,stderr};
}

test('filesystem constants support numeric open flags for creation, read/write and append',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    const result=await run(fs,`
      import {constants,openSync,closeSync,writeSync,readSync} from 'node:fs';
      import {O_RDONLY,O_WRONLY,O_RDWR,O_CREAT,O_EXCL,O_TRUNC,O_APPEND} from 'constants';
      if(O_RDONLY!==constants.O_RDONLY)throw new Error('constant mismatch');
      let fd=openSync('/output',O_RDWR|O_CREAT|O_EXCL|O_TRUNC,0o640);
      writeSync(fd,'abc');const buffer=Buffer.alloc(3);readSync(fd,buffer,0,3,0);console.log(buffer.toString());closeSync(fd);
      fd=openSync('/output',O_WRONLY|O_CREAT|O_APPEND);writeSync(fd,'d');closeSync(fd);
      fd=openSync('/output',O_RDONLY);console.log(require('fs').readFileSync(fd,'utf8'));closeSync(fd);
      try{openSync('/output',O_WRONLY|O_CREAT|O_EXCL|O_TRUNC);}catch(error){console.log(error.code);}
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'abc\nabcd\nEEXIST\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/output')),'abcd');
  }finally{await fs.destroy();}
});

test('file streams accept numeric equivalents of their supported string flags',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    const result=await run(fs,`
      const fs=require('fs'),{O_WRONLY,O_CREAT,O_TRUNC,O_RDONLY}=fs.constants;
      const output=fs.createWriteStream('/output',{flags:O_WRONLY|O_CREAT|O_TRUNC});
      const done=require('stream/promises').finished(output);output.end('streamed');await done;
      let text='';for await(const chunk of fs.createReadStream('/output',{flags:O_RDONLY}))text+=chunk;console.log(text);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'streamed\n');
  }finally{await fs.destroy();}
});

test('unsupported numeric flag combinations fail before truncation or creation',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await writeFuseFile(fs,'/input',new TextEncoder().encode('retained'));
    const result=await run(fs,`
      const fs=require('fs'),{O_WRONLY,O_CREAT,O_TRUNC}=fs.constants;
      for(const flags of [-1,NaN,1.5,2**32,2**32+(O_WRONLY|O_CREAT|O_TRUNC),O_CREAT]){
        for(const operation of [()=>fs.openSync('/input',flags),()=>fs.createWriteStream('/input',{flags})]){
          let failed=false;try{operation();}catch(error){failed=true;}
          if(!failed)throw new Error('unsupported numeric flags accepted');
        }
      }
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs,'/input')),'retained');
  }finally{await fs.destroy();}
});

test('stat mode combines provider permissions with virtual file type bits',async()=>{
  const fs=createMemoryFuseFileSystem();
  try{
    await mkdirFusePath(fs,'/directory',{mode:0o750});
    await writeFuseFile(fs,'/input',new TextEncoder().encode('x'),{mode:0o640});
    const result=await run(fs,`
      const fs=require('fs'),{S_IFMT,S_IFREG,S_IFDIR,S_IRUSR,S_IWUSR,S_IRGRP}=require('constants');
      const file=fs.statSync('/input'),directory=fs.statSync('/directory');
      console.log((file.mode&S_IFMT)===S_IFREG,(directory.mode&S_IFMT)===S_IFDIR);
      console.log(file.mode&0o7777,directory.mode&0o7777,(S_IRUSR|S_IWUSR|S_IRGRP)===0o640);
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'true true\n416 488 true\n');
  }finally{await fs.destroy();}
});

test('stat preserves unknown provider permissions instead of inventing a mode',async()=>{
  const memory=createMemoryFuseFileSystem();
  const fs=new Proxy(memory,{get(target,property){
    if(property==='lookup')return async (...args:Parameters<FuseFileSystem['lookup']>)=>{
      const entry=await target.lookup(...args),attr={...entry.attr};delete attr.mode;return {...entry,attr};
    };
    if(property==='getattr')return async (...args:Parameters<FuseFileSystem['getattr']>)=>{
      const attributes={...await target.getattr(...args)};delete attributes.mode;return attributes;
    };
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await writeFuseFile(memory,'/input',Uint8Array.of(42));
    const result=await run(fs,`const stat=require('fs').statSync('/input');console.log(stat.mode===undefined,stat.isFile());`);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'true true\n');
  }finally{await memory.destroy();}
});

test('the constants builtin cannot be replaced by a selected package',()=>{
  assert.throws(()=>createNodeCommand({libraries:[{constants:async()=>({source:'module.exports={};',names:[]})}]}),/Invalid library name/);
});


test('process.umask reports no extra mask and refuses setters without changing the host mask', async () => {
  const fs = createMemoryFuseFileSystem();
  const hostMask = process.umask();
  try {
    const result = await run(fs, `
      console.log(process.umask(), require('process').umask(undefined));
      for (const mask of [0, 0o077, '077', null, {}, NaN]) {
        let error;
        try { process.umask(mask); } catch (failure) { error = failure; }
        if (error?.code !== 'ERR_METHOD_NOT_IMPLEMENTED') throw new Error('mask change was accepted');
      }
      console.log(process.umask());
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '0 0\n0\n');
    assert.equal(process.umask(), hostMask);
  } finally { await fs.destroy(); }
});

test('the zero process mask preserves provider defaults and explicit descriptor and stream modes', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = scopeFuseFileSystem(memory, () => {}, new AbortController().signal, { creationMask: 0o077 });
  try {
    const result = await run(fs, `
      const fs = require('fs');
      if (process.umask() !== 0) throw new Error('unexpected extra mask');
      fs.writeFileSync('/default', 'x');
      fs.closeSync(fs.openSync('/descriptor', 'w', 0o666 & ~process.umask()));
      const output = fs.createWriteStream('/stream', {mode:0o640});
      output.end('x'); await require('stream/promises').finished(output);
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(memory, '/default')).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(memory, '/descriptor')).mode! & 0o777, 0o666);
    assert.equal((await statFusePath(memory, '/stream')).mode! & 0o777, 0o640);
  } finally { await fs.destroy(); await memory.destroy(); }
});
