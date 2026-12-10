import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

test('process.getBuiltinModule shares guest builtins and never loads consumer packages or host modules',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='',loaded=0;
  try {
    const result=await createNodeCommand({libraries:[{selected:async()=>{loaded++;return {source:'module.exports=42',names:[]};}}]}).execute({
      command:'node',args:['--input-type=module','-e',`
        import {getBuiltinModule} from 'node:process'; import fs from 'node:fs';
        if(getBuiltinModule('fs')!==fs||getBuiltinModule('node:process')!==process)throw new Error('ESM identity');
        for(const name of ['fs','fs/promises','process','buffer','path','module','stream','stream/promises','events','zlib','crypto','os','util']){
          if(getBuiltinModule(name)!==require(name)||getBuiltinModule('node:'+name)!==require(name))throw new Error(name+' identity');
        }
        const createRequire=getBuiltinModule('module').createRequire;
        const local=createRequire(new URL('file:///virtual/script.mjs'));
        if(local('fs')!==fs)throw new Error('createRequire identity');
        fs.writeFileSync('/file','virtual');console.log(getBuiltinModule('node:fs').readFileSync('/file','utf8'));
        for(const name of ['selected','none','node:fs/../../process','__proto__','constructor','node:node:fs','node:net','worker_threads','node:vm']){
          if(getBuiltinModule(name)!==undefined)throw new Error('exposed unavailable module '+name);
        }
        if(typeof process.binding!=='undefined'||fs.readFileSync.constructor('return typeof __host')()!=='undefined')throw new Error('host capability');
        for(const value of [undefined,null,42,{},new String('fs'),{toString(){throw new Error('coerced module')}}]){
          try{getBuiltinModule(value);throw new Error('accepted invalid name');}catch(error){
            if(!(error instanceof TypeError)||error.code!=='ERR_INVALID_ARG_TYPE')throw error;
          }
        }
        console.log(getBuiltinModule.call(null,'fs')===fs);
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.equal(stdout,'virtual\ntrue\n');assert.equal(loaded,0);
  } finally {await fs.destroy();}
});
