import {expect,it} from 'vitest';
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from './index.js';

async function checkpoint(source:string,expected:unknown,point=1,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const task=run(source,{snapshot,bindings:{mark:declareHostOperation((index=1)=>{
    if(index<point)throw new Error('Repeated thenable work');
    if(index===point)entered.resolve();
  },'re-issue')}});
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Finished before checkpoint')})]);
  try{await task.pause();return JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
}
async function resume(source:string,expected:unknown,snapshot:RunSnapshot){
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated thenable work')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:expected});
}
it.each(['before','after'])('retains thenable invocation %s settlement',async when=>{
  const source=`const log=[];return [await {then(resolve){${when==='after'?'resolve(7);':''}log.push('before');mark();${when==='before'?'resolve(7);':''}log.push('after')}},log]`;
  const expected=[7,['before','after']];
  const saved=await checkpoint(source,expected);
  await resume(source,expected,saved);
  await resume(source,expected,saved);
});
it('retains a Promise species constructor invoked by thenable assimilation',async()=>{
  const source=`let calls=0;class P extends Promise{constructor(executor){super(executor);if(++calls===2)mark()}}
    const p=new P(resolve=>resolve(7));return await p;`;
  const saved=await checkpoint(source,7);
  await resume(source,7,saved);
});
it('retains a Promise species constructor invoked by a direct then call',async()=>{
  const source=`let calls=0;class P extends Promise{constructor(executor){super(executor);if(++calls===1)mark()}}
    const p=Promise.resolve(7);p.constructor={[Symbol.species]:P};return await p.then(x=>x);`;
  const saved=await checkpoint(source,7);
  await resume(source,7,saved);
});

it('retains successive thenable checkpoints without repeating completed work',async()=>{
  const source='const log=[];return [await {then(resolve){log.push(1);mark(1);log.push(2);mark(2);resolve(7)}},log]';
  const expected=[7,[1,2]];
  let saved=await checkpoint(source,expected);
  saved=await checkpoint(source,expected,2,saved);
  await resume(source,expected,saved);
});
it.each(['constructor','species'])('retains a replaced Promise %s getter',async key=>{
  const source=key==='constructor'?'const p=Promise.resolve(7);Object.defineProperty(p,"constructor",{configurable:true,get(){delete this.constructor;mark();return Promise}});return await p.then(x=>x)'
    :'const p=Promise.resolve(7);const c={get [Symbol.species](){delete this[Symbol.species];mark();return Promise}};p.constructor=c;return await p.then(x=>x)';
  const saved=await checkpoint(source,7);
  await resume(source,7,saved);
});
it.each([false,true])('delivers cancellation into a thenable job (caught=%s)',async caught=>{
  const source=`const log=[];try{return [await {then(resolve){try{mark();log.push("missed")}${caught?'catch(e){log.push(e.message)}':''}finally{log.push("finally")}resolve(7)}},log]}catch(e){return [e.message,log]}`;
  const controller=new AbortController();const entered=Promise.withResolvers<void>();
  const original=run(source,{signal:controller.signal,bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  const outcome=original.then(value=>value,error=>({error:String(error)}));
  await entered.promise;let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort(new Error('stop'));original.resume();}
  const expected={ok:true,returnValue:caught?[7,['stop','finally']]:['stop',['finally']]};
  expect(await outcome).toMatchObject(expected);
  expect(await run(source,{snapshot,signal:AbortSignal.abort(new Error('stop')),bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated thenable')},'re-issue')}})).toMatchObject(expected);
});

it("accounts for local data in a suspended thenable invocation",async()=>{
  const source='return await {then(resolve){const data="x".repeat(8000);let sum=0;for(let i=0;i<1000;i++)sum+=i;mark();resolve([data.length,sum])}}';
  const expected=[8000,499500];const snapshot=await checkpoint(source,expected);
  const bindings={mark:declareHostOperation(()=>{throw new Error("Repeated thenable prefix")},"re-issue")};
  expect(await run(source,{snapshot,bindings,budget:new Budget({maxSteps:100})})).toMatchObject({ok:true,returnValue:expected});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});

it.each(['reason','new TypeError("bad")'])('preserves a thenable throwing %s',async thrown=>{
  const source=`const reason={};try{await {then(){mark();throw ${thrown}}}}catch(e){return ${thrown==='reason'?'e===reason':'e instanceof TypeError && e.message==="bad"'}}`;
  const snapshot=await checkpoint(source,true);
  await resume(source,true,snapshot);
});

it.each(['method','species'])('passes the original thrown value to rejection callbacks from %s',async kind=>{
  const source=kind==='method'?'const reason={};return await Promise.resolve({then(){mark();throw reason}}).then(undefined,e=>e===reason)'
    :'const reason={};const p=Promise.resolve(7);p.constructor={get [Symbol.species](){mark();throw reason}};return await new Promise(resolve=>resolve(p)).then(undefined,e=>e===reason)';
  const snapshot=await checkpoint(source,true);
  await resume(source,true,snapshot);
});
