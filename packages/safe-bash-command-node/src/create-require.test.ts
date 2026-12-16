import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

test('the module builtin cannot be replaced by a selected package',()=>{
  assert.throws(()=>createNodeCommand({libraries:[{module:async()=>({source:'module.exports={};',names:[]})}]}),/Invalid library name/);
});

async function run(source:string,options?:NodeCommandsOptions){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    await mkdirFusePath(fs,'/modules/café',{recursive:true});
    await writeFuseFile(fs,'/modules/café/value.cjs',new TextEncoder().encode(`module.exports={message:require('./value.json').message};`));
    await writeFuseFile(fs,'/modules/café/value.json',new TextEncoder().encode('{"message":"café 😀"}'));
    const result=await createNodeCommand(options).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('createRequire anchors relative dependencies to virtual paths and file URLs with a shared cache',async()=>{
  const result=await run(`
    import {createRequire} from 'node:module';
    const loaders=['/modules/café/entry.mjs','file:///modules/caf%C3%A9/entry.mjs',new URL('file:///modules/caf%C3%A9/')].map(createRequire);
    const first=loaders[0]('./value.cjs');
    for(const load of loaders){
      if(load('./value.cjs')!==first || load('node:fs')!==require('fs'))throw new Error('cache or builtin mismatch');
    }
    process.chdir('/modules');
    console.log(loaders[0]('./value.json').message,first.message);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'café 😀 café 😀\n');
});

test('createRequire resolves only configured bundles and virtual sources',async()=>{
  const result=await run(`
    const load=require('module').createRequire('/modules/café/entry.mjs');
    console.log(load('example').value,load('example')===require('example'));
    for(const name of ['unregistered','worker_threads','./missing.cjs']){
      try{load(name);throw new Error('unexpected module');}catch(error){console.log(error.code);}
    }
  `,{libraries:[{example:async()=>({source:'module.exports={value:42};',names:['value']})}]});
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'42 true\nMODULE_NOT_FOUND\nMODULE_NOT_FOUND\nMODULE_NOT_FOUND\n');
});

test('createRequire rejects relative paths, foreign URLs and encoded path separators',async()=>{
  const result=await run(`
    const {createRequire}=require('node:module');
    for(const filename of ['./relative.cjs','',null,42,{},'https://example.com/a','file://server/a','file:///a%2Fb']){
      let failed=false;try{createRequire(filename);}catch(error){failed=true;}
      if(!failed)throw new Error('invalid filename accepted: '+filename);
    }
  `);
  assert.equal(result.exitCode,0,result.stderr);
});

test('createRequire cannot suppress source budgets by catching a loader failure',async()=>{
  const result=await run(`
    try{require('module').createRequire('/entry.cjs')('large');}catch{}
  `,{libraries:[{large:async()=>({source:'module.exports='+JSON.stringify('x'.repeat(1000)),names:[]})}],limits:{sourceBytes:512}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/source limit exceeded/);
});
