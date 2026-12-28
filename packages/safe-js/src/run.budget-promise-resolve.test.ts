import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each(['all','allSettled','race','any'])('retains Promise.resolve calls nested in Promise.%s',async method=>{
 const source=`let log='';const items={[Symbol.iterator](){let i=0;return {next(){log+=i;return i<2?{value:Promise.resolve(++i),done:false}:{done:true}}}}};await 0;return [await Promise.${method}(items),log]`,initial=run(source),expected={ok:true,returnValue:[method==='all'?[1,2]:method==='allSettled'?[{status:'fulfilled',value:1},{status:'fulfilled',value:2}]:1,'012']};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each([
 ['nested Array.map',`let calls=0;await 0;const ps=[1,2].map(x=>{calls++;return Promise.resolve(x*2)});return [await ps[0],await ps[1],calls]`,[2,4,2]],
 ['constructor getter identity',`let calls=0;const p=Promise.resolve(3);Object.defineProperty(p,'constructor',{get(){calls++;return Promise}});await 0;return [Promise.resolve(p)===p,calls]`,[true,1]],
 ['custom constructor and resolver',`let log='';function C(executor){log+='c';executor(v=>{log+='r';this.value=v},()=>{});log+='e'}await 0;const p=Promise.resolve.call(C,7);return [p instanceof C,p.value,log]`,[true,7,'cer']],
 ['throwing constructor getter',`const marker={};let calls=0;const p=Promise.resolve(1);Object.defineProperty(p,'constructor',{get(){calls++;throw marker}});await 0;try{Promise.resolve(p)}catch(e){return [e===marker,calls]}`,[true,1]],
 ['thenable rejection',`const marker={};let log='';const v={get then(){log+='g';return function(resolve,reject){log+='t';reject(marker)}}};await 0;try{await Promise.resolve(v)}catch(e){return [e===marker,log]}`,[true,'gt']]
] as const)('retains Promise.resolve %s',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<180;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('independently restores Promise.resolve during capability construction',async()=>{
 const source=`let log='';function C(executor){log+='c';executor(v=>{log+='r';this.value=v},()=>{});log+='e'}await 0;const p=Promise.resolve.call(C,7);return [p.value,log]`,expected={ok:true,returnValue:[7,'cer']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  if(!Object.values(snapshot.heap as Record<string,any>).some(f=>f.kind==='reflection-frame'&&f.operation==='Promise.resolve'&&f.call!==undefined))continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No Promise.resolve construction checkpoint');
});

it.each([1,3])('retains nested Proxy constructor lookup across %s-step checkpoints',async maxSteps=>{
 const source=`let log='';const p=Promise.resolve(5);const inner=new Proxy(Promise.prototype,{get get(){log+='h2;';return function(){log+='t2;';return Promise}}});const outer=new Proxy(inner,{get get(){log+='h1;';return undefined}});Object.setPrototypeOf(p,outer);await 0;return [Promise.resolve(p)===p,log]`,expected={ok:true,returnValue:[true,'h1;h2;t2;']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it('retains Proxy constructor lookup while preparing await',async()=>{
 const source=`let log='';const p=Promise.resolve(5);const inner=new Proxy(Promise.prototype,{get get(){log+='h2;';return function(){log+='t2;';return Promise}}});const outer=new Proxy(inner,{get get(){log+='h1;';return undefined}});Object.setPrototypeOf(p,outer);await 0;return [await p,log]`,expected={ok:true,returnValue:[5,'h1;h2;t2;']},initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<80;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});
