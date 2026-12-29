import {expect,it} from 'vitest';
import {Budget,declareHostOperation,dump,restore,run,type RunSnapshot} from './index.js';

it.each([
  {name:'yield',source:'let c=0;async function* g(){c++;yield 7}const it=g();return [(await it.next()).value,c]',expected:[7,1]},
  {name:'return',source:'let c=0;async function* g(){c++;return 7}const it=g();const result=await it.next();return [result.value,result.done,c]',expected:[7,true,1]},
  {name:'finally',source:'let c=0;async function* g(){try{yield 7}finally{c++}}const it=g();await it.next();await it.return();return c',expected:1},
  {name:'empty body',source:'async function* g(){}return (await g().next()).done',expected:true},
  {name:'completed next',source:'async function* g(){yield 7}const it=g();await it.next();await it.next();return (await it.next()).done',expected:true},
  {name:'return before start',source:'async function* g(){throw 1}const r=await g().return(7);return [r.value,r.done]',expected:[7,true]},
  {name:'queued requests',source:'async function* g(){yield 7}const it=g();const a=it.next(),b=it.next();return [(await a).value,(await b).done]',expected:[7,true]},
  {name:'result then getter',steps:2,source:"const log=[];Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done'))log.push('result:'+this.value);return undefined}});async function* g(){yield 7;return 8}const it=g();const a=it.next();Promise.resolve().then(()=>log.push('tick'));const x=await a,y=await it.next();delete Object.prototype.then;return [x.value,y.value,log]",expected:[7,8,['result:7','tick','result:8']]},
  {name:'throwing result then getter',steps:2,source:"Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done'))throw 'result'}});async function* g(){yield 7}try{await g().next()}catch(e){delete Object.prototype.then;return e}",expected:'result'},
  {name:'explicit await',source:'async function* g(){await Promise.resolve(1);yield 7}return (await g().next()).value',expected:7},
  {name:'reentrant result then getter',steps:2,source:"let it,pending;const log=[];Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done')){log.push(this.value);if(this.value===7)pending=it.next()}return undefined}});async function* g(){yield 7;return 8}it=g();const a=await it.next(),b=await pending;delete Object.prototype.then;return [a.value,b.value,log]",expected:[7,8,[7,8]]},
  {name:'completed queue settlement',steps:2,source:"let it,pending,calls=0;Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done')){this.value=++calls;if(calls===1)pending=it.next()}return undefined}});it=(async function*(){})();const a=await it.next(),b=await pending;delete Object.prototype.then;return [a.value,b.value,calls]",expected:[1,2,2]},
  {name:'queued settlement after await',steps:2,source:"const log=[];Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done'))log.push(this.value);return undefined}});async function* g(){await 0;yield 7}const it=g();const p1=it.next(),p2=it.next();const a=await p1,b=await p2;delete Object.prototype.then;return [a.value,b.done,log]",expected:[7,true,[7,undefined]]},
  {name:'reentrant return settlement',steps:2,source:"let it,pending;Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done')&&this.value===7)pending=it.next();return undefined}});async function* g(){yield 1}it=g();const a=await it.return(7),b=await pending;delete Object.prototype.then;return [[a.value,a.done],[b.value,b.done]]",expected:[[7,true],[undefined,true]]},
  {name:'for await result settlement',steps:2,source:"const log=[];Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done'))log.push(this.value);return undefined}});async function* g(){yield 7}const values=[];for await(const x of g())values.push(x);delete Object.prototype.then;return [values,log]",expected:[[7],[7,undefined]]},
  {name:'delegated result settlement',steps:2,source:"const log=[];Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done'))log.push(this.value);return undefined}});async function* inner(){yield 7}async function* outer(){yield* inner()}const it=outer();const a=await it.next(),b=await it.next();delete Object.prototype.then;return [a.value,b.done,log]",expected:[7,true,[7,7,undefined,undefined]]},
])('retains async generator $name across step budgets',async({source,expected,steps=1})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:steps})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it('restores async generator settlement independently and checks its ownership',async()=>{
  const source="let calls=0;Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done')){let a=1;let b=a+1}return undefined}});async function* g(){calls++;yield 7}const result=await g().next();delete Object.prototype.then;return [result.value,calls]";
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:'budgetExceeded',budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const driver=Object.values(heap).find(node=>node.kind==='async-generator-driver'&&node.frame!==undefined);
    if(driver===undefined)continue;
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[7,1]});
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[7,1]});
    const changed=structuredClone(snapshot!);
    (changed.heap as Record<string,any>)[driver.frame.id].call.callee=driver.settling.capability.reject;
    expect(()=>restore(changed,{source})).toThrow();
    return;
  }
  throw new Error('No async generator settlement checkpoint');
});

it('preserves cancellation while a restored result getter is suspended',async()=>{
  const source="Object.defineProperty(Object.prototype,'then',{configurable:true,get(){if(Object.hasOwn(this,'done')){delete Object.prototype.then;mark();let a=1;let b=a+1}return undefined}});async function* g(){await 0;yield 7}try{return (await g().next()).value}catch(e){return 'caught:'+e}";
  const controller=new AbortController();
  const entered=Promise.withResolvers<void>();
  const original=run(source,{signal:controller.signal,bindings:{mark:declareHostOperation(()=>entered.resolve(),'re-issue')}});
  await entered.promise;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort('stop');original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:'caught:stop'});
  const restored=new AbortController();restored.abort('stop');
  expect(await run(source,{snapshot,signal:restored.signal,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated result getter')},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:'caught:stop'});
});
