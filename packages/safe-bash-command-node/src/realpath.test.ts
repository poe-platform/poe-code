import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(source:string){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await mkdirFusePath(fs,'/work/deep/sub',{recursive:true});
    await writeFuseFile(fs,'/work/deep/sub/café 😀',Uint8Array.of(42));
    await symlinkFusePath(fs,'deep/sub','/work/alias');
    await symlinkFusePath(fs,'/missing','/work/broken');
    await symlinkFusePath(fs,'loop2','/work/loop1');
    await symlinkFusePath(fs,'loop1','/work/loop2');
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/work',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('realpathSync follows virtual links and its native method preserves physical dotdot traversal',async()=>{
  const result=await run(`
    import {realpathSync} from 'node:fs';
    if(realpathSync!==require('fs').realpathSync)throw new Error('module identity');
    console.log(realpathSync('alias/café 😀'));
    console.log(realpathSync('alias/..'),realpathSync.native('alias/..'));
    console.log(realpathSync('missing/../deep'));
    console.log(realpathSync(''));
    process.chdir('deep');
    console.log(realpathSync.native('sub/café 😀'),process.cwd());
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'/work/deep/sub/café 😀\n/work /work/deep\n/work/deep\n/work\n/work/deep/sub/café 😀 /work/deep\n');
});

test('parent cancellation interrupts virtual realpath traversal',async()=>{
  const memory=createMemoryFuseFileSystem();const controller=new AbortController(),reason=new Error('cancel path lookup');
  const fs=new Proxy(memory,{get(target,property){
    if(property==='lookup')return async()=>{queueMicrotask(()=>controller.abort(reason));await new Promise<void>(resolve=>controller.signal.addEventListener('abort',()=>resolve(),{once:true}));throw reason;};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await assert.rejects(async()=>createNodeCommand().execute({
      command:'node',args:['-e',`require('fs').realpathSync.native('/blocked')`],fs,cwd:'/',env:{},signal:controller.signal,
      stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){assert.fail('caller cancellation is not a diagnostic');}},
    }),error=>error===reason);
  }finally{await memory.destroy();}
});

test('realpathSync supports UTF-8 bytes and alternate path encodings',async()=>{
  const result=await run(`
    const fs=require('fs');
    for(const resolve of [fs.realpathSync,fs.realpathSync.native]){
      const bytes=resolve('alias/café 😀',{encoding:'buffer'});
      if(!Buffer.isBuffer(bytes))throw new Error('expected Buffer');
      console.log(bytes.toString('hex'));
      console.log(resolve('alias/café 😀','base64'));
      console.log(resolve('alias/café 😀',{encoding:'utf8'}));
    }
  `);
  assert.equal(result.exitCode,0,result.stderr);
  const path=Buffer.from('/work/deep/sub/café 😀');
  assert.equal(result.stdout,(path.toString('hex')+'\n'+path.toString('base64')+'\n'+path.toString()+'\n').repeat(2));
});

test('realpathSync preserves filesystem errors and validates unsupported path/options',async()=>{
  const result=await run(`
    const fs=require('fs');
    for(const path of ['missing','broken','loop1','alias/café 😀/child']){
      try{fs.realpathSync.native(path);throw new Error('accepted invalid path');}
      catch(error){console.log(error.code);}
    }
    try{fs.realpathSync.native('');}catch(error){console.log(error.code);}
    for(const [path,options] of [[42,undefined],['a\\0b',undefined],['alias','invalid']]){
      try{fs.realpathSync(path,options);throw new Error('accepted invalid arguments');}
      catch(error){if(!(error instanceof TypeError))throw error;}
    }
    try{fs.realpathSync('alias',{encoding:'buffer',unknown:true});throw new Error('accepted unknown option');}
    catch(error){if(error.message!=='Unsupported fs option: unknown')throw error;}
    try{fs.readFileSync('alias/café 😀','buffer');throw new Error('readFile accepted buffer encoding');}
    catch(error){if(!(error instanceof TypeError))throw error;}
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'ENOENT\nENOENT\nELOOP\nENOTDIR\nENOENT\n');
});

test('realpath callbacks preserve legacy/native traversal and capture encoding options before scheduling',async()=>{
  const result=await run(`
    const fs=require('fs');let synchronous=true;
    for(const resolve of [fs.realpath,fs.realpath.native]){
      const options={encoding:'buffer'};
      resolve('alias/..',options,(error,path)=>{
        if(error)throw error;if(synchronous||!Buffer.isBuffer(path))throw new Error('callback contract');console.log(path.toString());
      });options.encoding='bogus';
      resolve('missing',error=>console.log(error.code));
    }
    try{fs.realpath('alias',undefined);}catch(error){console.log(error instanceof TypeError);}
    synchronous=false;Promise.resolve().then(()=>console.log('microtask'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'true\nmicrotask\n/work\nENOENT\n/work/deep\nENOENT\n');
});

test('realpath callback exceptions and rejected promises fail once',async()=>{
  for(const callback of [`()=>{throw new Error('callback failed')}`,`async()=>{throw new Error('callback failed')}`]) {
    const result=await run(`require('fs').realpath('.',${callback})`);
    assert.equal(result.exitCode,1);assert.match(result.stderr,/callback failed/);
  }
});

test('legacy realpath captures its absolute spelling before a subsequent chdir',async()=>{
  const result=await run(`
    require('fs').realpath('alias',(error,path)=>{if(error)throw error;console.log(path);});
    process.chdir('deep');
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'/work/deep/sub\n');
});
