import {fixture,readText,readTree,exists} from './native-fixture.mjs';
import {writeFuseFile,symlinkFusePath} from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {writeAtomically} from '../dist/io.js';

const temp={temporaryPath:()=>'/home/k/temp'};
test('native atomic writes exclusively and renames after checking both paths',async()=>{
 const f=await fixture({ '/home/k/target': 'before' });await writeAtomically(f.context,'/home/k/target','after',temp);assert.equal((await readText(f.storage,'/home/k/target')),'after');assert.equal((await exists(f.storage,'/home/k/temp')),false);
 const operations=f.events.map(event=>event[0]);
 assert.ok(operations.indexOf('write')>operations.indexOf('create'));
 assert.ok(operations.indexOf('rename')>operations.indexOf('write'));
 assert.equal(operations.includes('unlink'),false);
});
test('native atomic collisions preserve foreign temporary files and stop at ten',async()=>{
 const f=await fixture({ '/home/k/target': 'before' });await writeFuseFile(f.storage,'/home/k/temp',new TextEncoder().encode('foreign'));let generated=0;
 await assert.rejects(writeAtomically(f.context,'/home/k/target','after',{temporaryPath(){generated++;return '/home/k/temp';}}),e=>e.message==='Unable to create temporary mutation file for /home/k/target.');
 assert.equal(generated,10);assert.equal(f.events.filter(e=>e[0]==='unlink').length,0);assert.equal((await readText(f.storage,'/home/k/temp')),'foreign');assert.equal((await readText(f.storage,'/home/k/target')),'before');
});
test('native atomic write and rename failures clean temp and keep original errors',async()=>{
 for(const method of ["write",'rename']){
  const f=await fixture({ '/home/k/target': 'before' }),error=Object.assign(Error('injected'),{code:'EPERM'});f.context.fs[method]=async()=>{f.events.push([method]);throw error;};
  await assert.rejects(writeAtomically(f.context,'/home/k/target','after',temp),e=>e===error);assert.equal((await exists(f.storage,'/home/k/temp')),false);assert.ok(f.events.some(event=>event[0]==='unlink'));assert.equal((await readText(f.storage,'/home/k/target')),'before');
 }
 const f=await fixture({ '/home/k/target': 'before' }),error=Error('rename'),cleanup=Error('cleanup');f.context.fs.rename=async()=>{throw error;};f.context.fs.unlink=async()=>{throw cleanup;};await assert.rejects(writeAtomically(f.context,'/home/k/target','after',temp),e=>e===error);
});
test('native atomic rename collisions clean their own temp before retry',async()=>{
 const f=await fixture({ '/home/k/target': 'before' }),rename=f.context.fs.rename;let calls=0;f.context.fs.rename=async(...args)=>{if(++calls===1){f.events.push(['rename']);throw Object.assign(Error('collision'),{code:'EEXIST'});}return rename(...args);};
 await writeAtomically(f.context,'/home/k/target','after',temp);assert.equal(calls,2);assert.equal(f.events.filter(e=>e[0]==='unlink').length,1);assert.equal((await readText(f.storage,'/home/k/target')),'after');
});
test('native atomic target and temp symlinks fail at the original cleanup boundaries',async()=>{
 for(const target of [true,false]){const f=await fixture({ '/home/k/target': 'before' }),link=target?'/home/k/link':'/home/k/temp';await symlinkFusePath(f.storage,'/outside',link);
 await assert.rejects(writeAtomically(f.context,target?link:'/home/k/target','after',temp),e=>e.message===`Refusing mutation write through symbolic link: ${link}`);
 assert.equal(f.events.filter(e=>e[0]==='unlink').length,target?0:1);assert.equal((await readText(f.storage,'/home/k/target')),'before');}
});
test('native atomic random-path and target stat exceptions do not clean unrelated paths',async()=>{
 for(const method of ['temporaryPath','lookup']){
  const f=await fixture({ '/home/k/target': 'before' }),error=Error('identity');let injected=false;
  if(method==='lookup')f.context.fs.lookup=async()=>{injected=true;throw error;};
  await assert.rejects(writeAtomically(f.context,'/home/k/target','after',{temporaryPath(){if(method==='temporaryPath'){injected=true;throw error;}return '/home/k/temp';}}),e=>e===error);
  assert.equal(injected,true);assert.equal(f.events.filter(e=>e[0]==='unlink').length,0);
 }
});
test('native atomic effect traces match the current SDK writer',async()=>{
 const {runMutations}=await import('../../config-mutations/dist/execution/run-mutations.js');
 const {mergePreservingComments}=await import('../../config-mutations/dist/formats/json.js');
 function normalize(value){if(typeof value==='string'&&value.includes('.mutation-tmp-'))return value.slice(0,value.indexOf('.mutation-tmp-'))+'.mutation-tmp-ID';if(Array.isArray(value))return value.map(normalize);return value;}
 const before='{"enabled":false}\n',after=mergePreservingComments(before,{enabled:true});
 for(const method of [null,"write",'rename','unlink'])for(const code of ['EPERM','EEXIST']){
  const a=await fixture({ '/home/k/target': 'before' }),b=await fixture({ '/home/k/target': 'before' }),error=Object.assign(Error('same failure'),{code});
  for(const f of [a,b]){
   await writeFuseFile(f.storage,'/home/k/target',new TextEncoder().encode(before));

   if(method==='unlink'){f.context.fs.rename=async()=>{f.events.push(['rename']);throw error;};}
   if(method)f.context.fs[method]=async()=>{f.events.push([method]);throw error;};
  }
  const outcome=async(action)=>{try{await action();return {ok:true};}catch(e){return {error:{name:e.name,message:e.message,code:e.code}};}};
  let generated=0;
  assert.deepEqual(await outcome(()=>writeAtomically(a.context,'/home/k/target',after,{temporaryPath:()=>'/home/k/target.mutation-tmp-native'+(++generated)})),await outcome(()=>runMutations([{kind:'configMerge',target:'~/target',format:'json',value:{enabled:true}}],b.context)));
  assert.deepEqual(a.events.filter(event=>['create','write','rename','unlink'].includes(event[0])),b.events.filter(event=>['create','write','rename','unlink'].includes(event[0])));
  assert.deepEqual(Object.fromEntries(Object.entries((await readTree(a.storage))).map(([k,v])=>[normalize(k),v])),Object.fromEntries(Object.entries((await readTree(b.storage))).map(([k,v])=>[normalize(k),v])));
 }
});
test('native atomic target and generation errors do not inspect collision codes',async()=>{
 const f=await fixture({ '/home/k/target': 'before' }),error=Error('generation');Object.defineProperty(error,'code',{get(){throw Error('unnecessary collision lookup');}});
 await assert.rejects(writeAtomically(f.context,'/home/k/target','after',{temporaryPath(){throw error;}}),e=>e===error);
 const {runMutations}=await import('../../config-mutations/dist/execution/run-mutations.js');
 const a=await fixture({ '/home/k/target': 'before' }),b=await fixture({ '/home/k/target': 'before' });for(const g of [a,b]){await writeFuseFile(g.storage,'/home/k/target',new TextEncoder().encode('{}'));const e=Error('target');Object.defineProperty(e,'code',{get(){g.events.push(['code']);return 'EPERM';}});g.context.fs.lookup=async()=>{g.events.push(['lookup']);throw e;};}
 await assert.rejects(writeAtomically(a.context,'/home/k/target','after',temp));await assert.rejects(runMutations([{kind:'configMerge',target:'~/target',format:'json',value:{enabled:true}}],b.context));assert.deepEqual(a.events,b.events.filter(event=>!['start','error','complete'].includes(event[0])));
 for(const g of [a,b])assert.equal(g.events.filter(event=>event[0]==='lookup').length,1);
});
