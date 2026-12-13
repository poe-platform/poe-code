import {createMemoryFuseFileSystem} from '@poe-platform/safe-fs/fs/memory';
import {mkdirFusePath,writeFuseFile} from '@poe-platform/safe-fs/runtime-core';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {discoverWorkflowDocs,resolveWorkflowPath} from '../dist/index.js';
import {native} from '../dist/native.js';
test('workflow path normalization preserves SDK forms and absolute spelling',()=>{
 for(const input of ['~','~/../plans.md','./docs/../plan.md','/repo/../plan.md','~other','']) {
  const expected=input==='~'?'/home':input.startsWith('~/')?path.join('/home',input.slice(2)):path.isAbsolute(input)?input:path.resolve('/repo',input);
  assert.equal(resolveWorkflowPath(input,'/repo','/home'),expected);
 }
});
test('glob matching retains UTF-16 literals and ECMAScript Unicode casing',()=>{
 for(const name of ['PLAN.MD','plan.md','İ.MD','Σ.MD','ß.md','𐐀.MD','\ud800.MD','__proto__','constructor',''])
  for(const glob of ['*','*.md','*.MD','*.','*.İ.MD','__proto__','PLAN.MD','']) {
   const expected=glob==='*'||(glob.startsWith('*.')?name.toLowerCase().endsWith(glob.slice(1).toLowerCase()):name===glob);
   assert.equal(native.harnessMatchesGlob(name,name.toLowerCase(),glob,glob.toLowerCase()),expected,JSON.stringify([name,glob]));
  }
 assert.equal(native.harnessMatchesGlob('x.md','x.md','*.md',''),false);
});
test('discovery preserves filesystem failure identity and literal prototype names',async(t)=>{
 const fs=createMemoryFuseFileSystem();t.after(()=>fs.destroy());
 const error={code:'EACCES'},seen=[];
 for(const [scope,names] of [['/repo',['__proto__','constructor']],['/home',['__proto__','other']]]){
  const directory=scope+'/.poe-code/plans';await mkdirFusePath(fs,directory,{recursive:true});
  for(const name of names)await writeFuseFile(fs,directory+'/'+name,new Uint8Array());
 }
 assert.deepEqual(await discoverWorkflowDocs({cwd:'/repo',homeDir:'/home',subDirectory:'plans',glob:'*',fs}),['/home/.poe-code/plans/other','/repo/.poe-code/plans/__proto__','/repo/.poe-code/plans/constructor']);
 fs.lookup=async()=>{seen.push('lookup');throw error;};
 await assert.rejects(discoverWorkflowDocs({cwd:'/repo',homeDir:'/home',subDirectory:'plans',fs}),e=>e===error);
 seen.length=0;
 await assert.rejects(discoverWorkflowDocs({cwd:'/repo',homeDir:'/home',subDirectory:'../../outside',fs}),/remain within/);
 assert.equal(seen.length,0);
});
