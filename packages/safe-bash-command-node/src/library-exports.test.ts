import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeLibrary } from './index.js';

async function run(library:NodeLibrary,source:string){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand({libraries:[library]}).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('registered JSON package subpaths evaluate prepared CommonJS while virtual JSON files parse as JSON',async()=>{
  let loads=0;
  const result=await run({'example/package.json':async()=>{loads++;return {source:'module.exports={version:"1.2.3"};',names:['version']};}},`
    import metadata,{version} from 'example/package.json';const fs=require('fs'),a=require('assert/strict');
    a.equal(version,'1.2.3');a.equal(metadata,require('example/package.json'));
    fs.writeFileSync('/local.json','{"version":"virtual"}');const local=require('/local.json');a.equal(local.version,'virtual');
    a.equal((await import('/local.json')).default,local);console.log(version,local.version);
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'1.2.3 virtual\n');assert.equal(loads,1);
});

test('prepared bundle named exports preserve arbitrary string keys as valid module export names',async()=>{
  const names=['hyphen-name','with space','quote"name','日本語','','await','line\nbreak','nul\0key'];
  const values=Object.fromEntries(names.map((name,index)=>[name,index]));
  const result=await run({example:async()=>({source:'module.exports='+JSON.stringify(values)+';',names})},`
    import * as namespace from 'example';import {'hyphen-name' as hyphen,'日本語' as unicode} from 'example';
    const a=require('assert/strict'),common=require('example');a.equal(namespace.default,common);
    for(const name of ${JSON.stringify(names)})a.equal(namespace[name],common[name]);
    a.equal(hyphen,0);a.equal(unicode,3);a.equal(Object.keys(namespace).length,${names.length+1});console.log('string exports');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'string exports\n');
});
