import {fixture,readTree} from './native-fixture.mjs';
import {symlinkFusePath} from '@poe-code/safe-fs/runtime-core';
import assert from 'node:assert/strict';
import {test} from 'node:test';

import {runMutations as original} from '../../config-mutations/dist/execution/run-mutations.js';
import {runMutations as rust} from '../dist/execution.js';

async function compare(mutations,initial,settings){
 const a=await fixture(initial,settings),b=await fixture(initial,settings);
 const outcome=async(fn,f)=>{try{return {result:await fn(mutations,f.context,{token:'context'})};}catch(e){return {error:{name:e.name,message:e.message,code:e.code}};}};
 assert.deepEqual(await outcome(rust,a),await outcome(original,b));assert.deepEqual(a.events,b.events);assert.deepEqual((await readTree(a.storage)),(await readTree(b.storage)));
}
test('native file mutations match injected filesystem calls, outcomes and dry runs',async()=>{
 for(const dryRun of [false,true]){
  for(const path of ['~/new/dir','~','~./hidden','~.','~name','~\\dir','~/../escape','~/a/../../escape','/absolute','',null])await compare([{kind:'ensureDirectory',path}],{}, {dryRun});
  for(const force of [false,true])for(const noRm of [false,true])for(const path of ['~/empty','~/filled','~/missing'])await compare([{kind:'removeDirectory',path,force}],{'/home/k/empty':null,'/home/k/filled/file':'x'},{dryRun,noRm});
  for(const mode of [0o644,0o755,0,0o100755,NaN,Infinity])for(const noChmod of [false,true])for(const target of ['~/keep','~/missing'])await compare([{kind:'chmod',target,mode}],{}, {dryRun,noChmod});
  for(const whenEmpty of [false,true])for(const content of ['',' \u{feff}\u{a0}\r\n','data','\u200b'])await compare([{kind:'removeFile',target:'~/remove',whenEmpty}],{'/home/k/remove':content},{dryRun});
 }
 await compare([{kind:'ensureDirectory',path:'~/new'},{kind:'removeFile',target:'~/keep'},{kind:'chmod',target:'~/new',mode:0o700}],{},{});
});
test('native path mapping and observer resolver order match original',async()=>{
 for(const path of ['~/file','~','~./hidden','~/nested/../file'])await compare([{kind:'ensureDirectory',path}],{}, {mapper:'/mapped'});
 function inputs(events){let count=0;return [{kind:'ensureDirectory',path(options){events.push(['resolver',++count,options.token]);return count===1?'~/pending':'~/actual';}},{kind:'removeFile',label:'Keep custom label',target:'~/missing'}];}
 const a=await fixture(),b=await fixture();assert.deepEqual(await rust(inputs(a.events),a.context,{token:'context'}),await original(inputs(b.events),b.context,{token:'context'}));assert.deepEqual(a.events,b.events);
 const error=Error('resolver error');for(const fn of [rust,original]){const f=await fixture();await assert.rejects(fn([{kind:'chmod',target(){throw error;},mode:0o700}],f.context),e=>e===error);assert.equal(f.events[0][0],'start');assert.equal(f.events[1][0],'error');}
});
test('native remove guards reset regex state and keep exception identity',async()=>{
 for(const fn of [rust,original]){
  const f=await fixture({'/home/k/remove':' \nabc\n '}),guard=/abc/g;guard.lastIndex=200;
  const result=await fn([{kind:'removeFile',target:'~/remove',whenContentMatches:guard,whenEmpty:true}],f.context);
  assert.equal(result.changed,false);assert.equal(guard.lastIndex,3);
  const error=Error('guard failure');const g=await fixture();await assert.rejects(fn([{kind:'removeFile',target:'~/keep',whenContentMatches:{test(){throw error;}}}],g.context),e=>e===error);
 }
});
test('native write traversal rejects symlinks and filesystem failures preserve identity',async()=>{
 for(const kind of ['ensureDirectory','chmod'])for(const dryRun of [false,true]){
  const a=await fixture(),b=await fixture();await symlinkFusePath(a.storage,'/outside','/home/k/link');await symlinkFusePath(b.storage,'/outside','/home/k/link');
  const mutation={kind,path:'~/link/target',target:'~/link/target',mode:0o700};
  const message='Refusing mutation write through symbolic link: /home/k/link';
  a.context.dryRun=dryRun;b.context.dryRun=dryRun;
  await assert.rejects(rust([mutation],a.context),e=>e.message===message);await assert.rejects(original([mutation],b.context),e=>e.message===message);assert.deepEqual(a.events,b.events);
 }
 for(const code of ['ENOENT','EPERM'])for(const method of ["read",'unlink',"getattr",'mkdir',"rmdir",'readdir',"setattr"]){
  const error=Object.assign(Error('injected failure'),{code});
  const mutations={read:{kind:'removeFile',target:'~/keep'},unlink:{kind:'removeFile',target:'~/keep'},getattr:{kind:'chmod',target:'~/keep',mode:0o700},mkdir:{kind:'ensureDirectory',path:'~/new'},rmdir:{kind:'removeDirectory',path:'~/empty'},readdir:{kind:'removeDirectory',path:'~/empty'},setattr:{kind:'chmod',target:'~/keep',mode:0o700}};
  await compare([mutations[method]],{'/home/k/empty':null},{fail:{[method]:error}});
 }
 for(const fn of [rust,original]){const error=Object.assign(Object.create({code:'ENOENT'}),{message:'inherited code'}),f=await fixture({},{fail:{read:error}});await assert.rejects(fn([{kind:'removeFile',target:'~/keep'}],f.context),e=>e===error);}
});
test('native observers stop at the same boundaries and preserve thrown errors',async()=>{
 for(const name of ['onStart','onComplete','onError'])for(const fn of [rust,original]){
  const error=Error('observer failure'),f=await fixture();f.context.observers[name]=()=>{throw error;};
  const mutation=name==='onError'?{kind:'chmod',target:'invalid',mode:1}:{kind:'ensureDirectory',path:'~/new'};
  await assert.rejects(fn([mutation],f.context),e=>e===error);
  assert.equal(f.events.filter(e=>e[0]==='mkdir').length,name==='onComplete'?1:0);
 }
});
test('native file execution reads operation controls lazily and observes async mutations',async()=>{
 for(const fn of [rust,original]){
  const f=await fixture();const mutation={kind:'ensureDirectory',path:'~/new',get mode(){throw Error('unrelated mode');},get force(){throw Error('unrelated force');},get whenEmpty(){throw Error('unrelated guard');}};
  assert.equal((await fn([mutation],f.context)).changed,true);
  const g=await fixture();const lookup=g.context.fs.lookup;let injected=false;g.context.fs.lookup=async(...args)=>{injected=true;g.context.dryRun=true;return lookup(...args);};
  const result=await fn([{kind:'chmod',target:'~/keep',mode:0o700}],g.context);assert.equal(injected,true);assert.equal(result.changed,true);assert.equal(g.events.filter(e=>e[0]==="setattr").length,0);
  const h=await fixture();Object.defineProperty(h.context.fs,"rmdir",{get(){throw Error('unused rm');}});
  assert.equal((await fn([{kind:'removeDirectory',path:'~/missing'}],h.context)).changed,false);
  const i=await fixture();await fn([{kind:'removeFile',target:'~/missing',get whenEmpty(){throw Error('unused guard');}}],i.context);
 }
});
test('native control getters and permission call mode keep original evaluation order',async()=>{
 function inputs(events,kind){const value={kind,path:'~/empty',target:'~/keep'};for(const [name,initial]of [['force',false],['whenEmpty',false],['whenContentMatches',/value/g]])Object.defineProperty(value,name,{get(){events.push(['control',name]);return initial;}});let mode=0o700;Object.defineProperty(value,'mode',{get(){events.push(['control','mode',mode]);return mode++;}});return value;}
 for(const kind of ['ensureDirectory','removeDirectory','removeFile','chmod']){
  const a=await fixture({'/home/k/empty':null}),b=await fixture({'/home/k/empty':null});
  for(const f of [a,b])Object.defineProperty(f.context,'dryRun',{get(){f.events.push(['control','dryRun']);return false;}});
  assert.deepEqual(await rust([inputs(a.events,kind)],a.context),await original([inputs(b.events,kind)],b.context));assert.deepEqual(a.events,b.events);assert.deepEqual((await readTree(a.storage)),(await readTree(b.storage)));
 }
});
