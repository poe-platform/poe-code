import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

const {outputFiles}=await build({stdin:{contents:'module.exports=require("nanoid")',resolveDir:fileURLToPath(new URL('..',import.meta.url))},bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,external:[...builtinModules,'node:*']});
const libraries=[{nanoid:async()=>({source:outputFiles[0]!.text,names:['nanoid','customAlphabet','random']})}];

test('prepared Nano ID uses cryptographic pools for normal imports, custom alphabets and file output',async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand({libraries}).execute({command:'node',args:['--input-type=module','-e',`
      import {nanoid,customAlphabet,random} from 'nanoid';const a=require('assert/strict');
      Math.random=()=>{throw new Error('insecure random fallback');};
      a.equal(nanoid,require('nanoid').nanoid);const ids=[];
      for(let index=0;index<300;index++){const id=nanoid();a.equal(id.length,21);a.ok(Array.from(id).every(c=>'_-0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.includes(c)));ids.push(id);}
      a.equal(new Set(ids).size,ids.length);a.equal(nanoid(0),'');a.equal(nanoid(1024).length,1024);
      const hex=customAlphabet('0123456789abcdef',32);for(let index=0;index<200;index++){const id=hex();a.equal(id.length,32);a.ok(Array.from(id).every(c=>'0123456789abcdef'.includes(c)));}
      a.equal(hex(0),'');a.equal(random(700).length,700);try{random(1025);throw new Error('oversized ID accepted');}catch(error){a.ok(error instanceof RangeError);}
      require('fs').writeFileSync('/ids.json',JSON.stringify(ids));console.log('secure ID pools');
    `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'secure ID pools\n');
    const ids=JSON.parse(new TextDecoder().decode(await readFuseFile(fs,'/ids.json'))) as string[];
    assert.equal(ids.length,300);assert.equal(new Set(ids).size,300);
  }finally{await fs.destroy();}
});

test('prepared Nano ID pool allocation cannot evade the invocation crypto budget',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const fs=createMemoryFuseFileSystem();let stderr='';
  try{
    const result=await createNodeCommand({libraries,limits:{fileBytes:1024}}).execute({command:'node',args:['-e',`try{require('nanoid').nanoid();}catch{}`],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode,1);assert.match(stderr,/crypto limit exceeded/);assert.equal(calls,0);
  }finally{await fs.destroy();}
});
