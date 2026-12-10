import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import fastGlob from 'fast-glob';
import { createFsFromVolume, Volume } from 'memfs';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

const {outputFiles}=await build({
  stdin:{contents:'module.exports=require("fast-glob")',resolveDir:fileURLToPath(new URL('..',import.meta.url))},
  bundle:true,write:false,format:'cjs',platform:'node',target:'es2022',minify:true,external:[...builtinModules,'node:*'],
});
const library={'fast-glob':async()=>({source:outputFiles[0]!.text,names:[]})};
const files={
  '/project/top.txt':'top','/project/a/one.txt':'one','/project/a/skip.txt':'skip',
  '/project/a/b/two.txt':'two','/project/a/code.js':'js','/project/a/code.ts':'ts',
  '/project/.hidden.txt':'hidden','/project/.secret/file.txt':'secret',
  '/project/日本語/café.txt':'Unicode','/project/literal[1].txt':'literal',
};
const cases: {patterns:string|string[];options?:fastGlob.Options}[]=[
  {patterns:['**/*.txt','!**/skip*']},
  {patterns:'**/*.{js,ts}'},
  {patterns:'**/+(one|two).txt'},
  {patterns:'**/*.txt',options:{dot:true,ignore:['a/skip*']}},
  {patterns:['a/one.txt','a/missing.txt','a/*.txt']},
  {patterns:'/project/a/**/*.txt'},
  {patterns:'**',options:{onlyDirectories:true,markDirectories:true,deep:2}},
  {patterns:'**/*.txt',options:{absolute:true,followSymbolicLinks:false}},
  {patterns:'**/*.txt',options:{followSymbolicLinks:false,stats:true}},
  {patterns:'literal\\[1\\].txt'},
  {patterns:'**/*.TXT',options:{caseSensitiveMatch:false}},
  {patterns:'**',options:{cwd:'/missing'}},
];
for(const mode of ['sync','async','stream'])test(`prepared fast-glob ${mode} traverses virtual files, metadata and symlinks like native Node`,async()=>{
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  const native=createFsFromVolume(Volume.fromJSON(files));native.symlinkSync('a','/project/alias');native.symlinkSync('missing','/project/broken');
  const expected=[];
  for(const item of cases){
    const entries=await fastGlob(item.patterns,{cwd:'/project',...item.options,fs:native as unknown as fastGlob.FileSystemAdapter});
    expected.push(entries.map(entry=>typeof entry==='string'?entry:{path:entry.path,name:entry.name,file:entry.dirent.isFile(),link:entry.dirent.isSymbolicLink(),size:entry.stats?.size}).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))));
  }
  try {
    for(const [path,value]of Object.entries(files)){
      await mkdirFusePath(fs,path.slice(0,path.lastIndexOf('/')),{recursive:true});await writeFuseFile(fs,path,new TextEncoder().encode(value));
    }
    await symlinkFusePath(fs,'a','/project/alias');await symlinkFusePath(fs,'missing','/project/broken');
    const result=await createNodeCommand({libraries:[library]}).execute({
      command:'node',args:['--input-type=module','-e',`
        const glob=require('fast-glob'),a=require('assert/strict');
        for(const item of ${JSON.stringify(cases)}){
          const options={cwd:'/project',...item.options};let entries;
          if('${mode}'==='sync')entries=glob.sync(item.patterns,options);
          else if('${mode}'==='async')entries=await glob(item.patterns,options);
          else {entries=[];for await(const entry of glob.stream(item.patterns,options))entries.push(entry);}
          console.log(JSON.stringify(entries.map(entry=>typeof entry==='string'?entry:{path:entry.path,name:entry.name,file:entry.dirent.isFile(),link:entry.dirent.isSymbolicLink(),size:entry.stats?.size})));
        }
        a.equal(glob.isDynamicPattern('**/*.txt'),true);a.equal(glob.isDynamicPattern('a/one.txt'),false);
        a.equal(glob.sync(glob.escapePath('literal[1].txt'),{cwd:'/project'})[0],'literal[1].txt');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);
    assert.deepEqual(stdout.trim().split('\n').map(line=>JSON.parse(line).sort((a:unknown,b:unknown)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))),expected);
  }finally{await fs.destroy();}
});

for(const mode of ['sync','async','stream'])test(`prepared fast-glob ${mode} preserves provider errors and closes directories`,async()=>{
  const memory=createMemoryFuseFileSystem();let opened=0,released=0,stdout='',stderr='';
  const fs=new Proxy(memory,{get(target,key){
    if(key==='opendir')return async(...args:Parameters<typeof memory.opendir>)=>{const handle=await target.opendir(...args);opened++;return handle;};
    if(key==='releasedir')return async(...args:Parameters<typeof memory.releasedir>)=>{released++;return target.releasedir(...args);};
    if(key==='readdir')return async()=>{throw Object.assign(new Error('denied by provider'),{code:'EACCES'});};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await createNodeCommand({libraries:[library]}).execute({
      command:'node',args:['--input-type=module','-e',`
        const glob=require('fast-glob'),a=require('assert/strict');
        async function read(options){
          if('${mode}'==='sync')return glob.sync('**/*',options);
          if('${mode}'==='async')return glob('**/*',options);
          const entries=[];for await(const entry of glob.stream('**/*',options))entries.push(entry);return entries;
        }
        for(const suppressErrors of [false,true]){
          try{const entries=await read({cwd:'/',suppressErrors});a.ok(suppressErrors);a.equal(entries.length,0);}
          catch(error){a.equal(suppressErrors,false);a.equal(error.code,'EACCES');a.equal(error.message,'denied by provider');}
        }
        console.log('provider errors verified');
      `],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,0,stderr);assert.equal(stdout,'provider errors verified\n');assert.equal(opened,2);assert.equal(released,opened);
  }finally{await memory.destroy();}
});

test('fast-glob symlink cycles obey invocation limits even when errors are suppressed',async()=>{
  const memory=createMemoryFuseFileSystem();let opened=0,released=0,stderr='';
  const fs=new Proxy(memory,{get(target,key){
    if(key==='opendir')return async(...args:Parameters<typeof memory.opendir>)=>{const handle=await target.opendir(...args);opened++;return handle;};
    if(key==='releasedir')return async(...args:Parameters<typeof memory.releasedir>)=>{released++;return target.releasedir(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    await mkdirFusePath(memory,'/tree');await writeFuseFile(memory,'/tree/file',Uint8Array.of(42));await symlinkFusePath(memory,'.','/tree/again');
    const result=await createNodeCommand({libraries:[library],limits:{operations:30}}).execute({
      command:'node',args:['--input-type=module','-e',`try{await require('fast-glob')('**/*',{cwd:'/tree',suppressErrors:true});}catch{};`],
      fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,1);assert.match(stderr,/operations limit/);assert.ok(opened>0);assert.equal(released,opened);
  }finally{await memory.destroy();}
});
