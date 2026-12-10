import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, FsError, toByteSource, type FuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(fs: FuseFileSystem, source: string, signal = new AbortController().signal) {
  let stdout='',stderr='';
  const result=await createNodeCommand().execute({
    command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal,stdin:toByteSource(''),
    stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
  });
  return {...result,stdout,stderr};
}

test('access checks provider permissions with Node masks through synchronous, callback and promise APIs',async()=>{
  const memory=createMemoryFuseFileSystem(), masks:number[]=[];
  const fs=new Proxy(memory,{get(target,key){
    if(key==='access')return async(...args:Parameters<FuseFileSystem['access']>)=>{masks.push(args[1]);if(args[1]&2)throw new FsError('EACCES');return target.access(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try {
    await mkdirFusePath(memory,'/deep/sub',{recursive:true});await writeFuseFile(memory,'/deep/file',Uint8Array.of(42));
    await symlinkFusePath(memory,'/deep/sub','/alias');await symlinkFusePath(memory,'/absent','/dangling');
    const result=await run(fs,`
      import {accessSync,access,constants} from 'node:fs';const fs=require('fs');
      console.log(constants.F_OK,constants.R_OK,constants.W_OK,constants.X_OK);
      accessSync('/alias/../file',constants.R_OK);await fs.promises.access('/deep/file');
      let returned=false;access('/deep',constants.R_OK|constants.X_OK,error=>{if(!returned)throw new Error('sync callback');console.log('callback',error);});returned=true;
      for(const action of [()=>accessSync('/deep/file',constants.W_OK),()=>fs.promises.access('/deep/file',7),()=>fs.promises.access('/dangling')]) {
        try{await action();throw new Error('accepted inaccessible path');}catch(error){console.log(error.code);}
      }
      access('/missing',error=>console.log(error.code));
      for(const mode of [-1,8,1.5,'4',null]) {
        try{accessSync('/deep/file',mode);throw new Error('accepted invalid mask');}catch(error){if(error.message==='accepted invalid mask')throw error;}
      }
      try{access('/deep/file',()=>{});access('/deep/file',undefined);}catch(error){console.log(error instanceof TypeError);}
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.equal(result.stdout,'0 4 2 1\nEACCES\nEACCES\nENOENT\ntrue\ncallback null\nENOENT\n');
    assert.deepEqual(masks,[1,4,0,2,7,5,0]);
  } finally {await memory.destroy();}
});

for(const failure of ['access','cancel'] as const) {
  test('access releases retained paths after '+failure,async()=>{
    const memory=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel access');
    let lookups=0,forgotten=0;
    const fs=new Proxy(memory,{get(target,key){
      if(key==='lookup')return async(...args:Parameters<FuseFileSystem['lookup']>)=>{const entry=await target.lookup(...args);lookups++;return entry;};
      if(key==='forget')return async(...args:Parameters<FuseFileSystem['forget']>)=>{forgotten+=args[1];return target.forget(...args);};
      if(key==='access')return async()=>{if(failure==='cancel'){controller.abort(reason);throw reason;}throw new FsError('EACCES');};
      const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
    }});
    try {
      await writeFuseFile(memory,'/file',Uint8Array.of(42));
      const execute=()=>run(fs,`require('fs').access('/file',error=>console.log(error.code))`,controller.signal);
      if(failure==='cancel')await assert.rejects(execute,error=>error===reason);
      else {const result=await execute();assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'EACCES\n');}
      assert.ok(lookups>0);assert.equal(lookups,forgotten);
    } finally {await memory.destroy();}
  });
}

test('access callback throws and returned promise failures reach the command result',async()=>{
  const fs=createMemoryFuseFileSystem();
  try {
    for(const callback of [`()=>{throw new Error('callback failed')}`,`async()=>{throw new Error('callback failed')}`]) {
      const result=await run(fs,`require('fs').access('/',${callback})`);
      assert.equal(result.exitCode,1);assert.match(result.stderr,/callback failed/);
    }
  } finally {await fs.destroy();}
});
