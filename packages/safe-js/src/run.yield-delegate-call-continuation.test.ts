import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name:"sync next",source:"function* inner(){mark();yield 7}function* outer(){yield* inner()}return outer().next().value"},
  {name:"async next",source:"async function* inner(){mark();yield 7}async function* outer(){yield* inner()}return (await outer().next()).value"},
  {name:"async from sync next",source:"function* inner(){mark();yield 7}async function* outer(){yield* inner()}return (await outer().next()).value"},
  {name:"ordinary next",source:"const iterator={next(value){mark();return {value:arguments.length===1&&value===undefined?7:0,done:false}},[Symbol.iterator](){return this}};function* outer(){yield* iterator}return outer().next().value"},
  {name:"async next prefix",source:"const iterator={async next(){mark();await 0;return {value:7,done:false}},[Symbol.asyncIterator](){return this}};async function* outer(){yield* iterator}return (await outer().next()).value"},
  {name:"sent value",source:"function* inner(){const value=yield 1;mark();return value}function* outer(){return yield* inner()}const g=outer();g.next();return g.next(7).value"},
  {name:"return",source:"function* inner(){try{yield 1}finally{mark();const tail=1}}function* outer(){yield* inner()}const g=outer();g.next();return g.return(7).value"},
  {name:"throw",source:"function* inner(){try{yield 1}catch(error){mark();return error}}function* outer(){return yield* inner()}const g=outer();g.next();return g.throw(7).value"},
  {name:"missing throw cleanup",source:"const iterator={next(){return {value:1,done:false}},return(){mark();return {done:true}},[Symbol.iterator](){return this}};function* outer(){yield* iterator}const g=outer();g.next();try{g.throw(1)}catch(error){return error instanceof TypeError?7:0}"},
  {name:"async return",source:"async function* inner(){try{yield 1}finally{mark();const tail=1}}async function* outer(){yield* inner()}const g=outer();await g.next();return (await g.return(7)).value"},
  {name:"async throw",source:"async function* inner(){try{yield 1}catch(error){mark();return error}}async function* outer(){return yield* inner()}const g=outer();await g.next();return (await g.throw(7)).value"},
])("retains the delegated iterator caller: $name",async({source})=>{
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before delegated iterator checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Completed delegated work repeated");},"re-issue")}}))
      .toMatchObject({ok:true,returnValue:7});
});

it("retains delegated local data and resumes within the remaining budget",async()=>{
  const source='function* inner(){let sum=0;for(let i=0;i<1000;i++)sum+=i;const data="x".repeat(8000);mark();return [sum,data.length]}function* outer(){return yield* inner()}return outer().next().value';
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue")};
  const original=run(source,{bindings});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[499500,8000]});}
  expect(await run(source,{snapshot,bindings,budget:new Budget({maxSteps:100})})).toMatchObject({ok:true,returnValue:[499500,8000]});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});

it("requires a delegated caller, matching argument and receiver",async()=>{
  const source='function* inner(){const value=yield 1;mark();return value}function* outer(){return yield* inner()}const g=outer();g.next();return g.next({result:7}).value.result';
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue")};
  const original=run(source,{bindings});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:7});
  const {restore}=await import('./restore.js');
  for(const mutate of [
    (state:any)=>{delete state.completion;},
    (state:any)=>{state.phase='return';},
    (state:any)=>{state.awaitState={kind:'result'};},
    (state:any)=>{state.call.thisValue=state.call.args;},
    (state:any)=>{state.call.callee=state.call.thisValue;},
    (state:any)=>{delete state.call.frame;},
    (state:any,changed:any)=>{changed.heap[state.call.args.id].items=[];},
    (state:any,changed:any)=>{changed.heap[state.call.args.id].items=[8];},
    (state:any,changed:any)=>{changed.heap[state.call.frame.id].expressionStates={1:structuredClone(state)};}
  ]){
    const changed=structuredClone(snapshot);
    const owner=Object.values(changed.heap).find((node:any)=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='yield-delegate'&&state.call)) as any;
    const state=Object.values(owner.expressionStates).find((state:any)=>state.kind==='yield-delegate'&&state.call);
    mutate(state,changed);
    expect(()=>restore(changed,{source}),String(mutate)).toThrow();
  }
});

it.each([false,true])("preserves cancellation through a delegated checkpoint (adapter=%s)",async adapter=>{
  const source=`const events=[];${adapter?'':'async '}function* inner(){try{mark();yield ${adapter?'':'await '}wait()}finally{events.push('finally')}}async function* outer(){yield* inner()}try{return (await outer().next()).value}catch(error){return [error.message,events]}`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const controller=new AbortController();
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue"),wait:declareHostOperation(()=>new Promise(()=>{}),"re-issue")};
  const original=run(source,{bindings,signal:controller.signal});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{controller.abort(new Error('stop'));original.resume();}
  expect(await original).toMatchObject({ok:true,returnValue:['stop',['finally']]});
  const restoredController=new AbortController();restoredController.abort(new Error('stop'));
  expect(await run(source,{snapshot,bindings,signal:restoredController.signal})).toMatchObject({ok:true,returnValue:['stop',['finally']]});
});

it.each(["", "async "])("restores every scheduled %sdelegated checkpoint",async prefix=>{
  const source=`${prefix}function* inner(){yield 1;return 7}${prefix}function* outer(){return yield* inner()}const g=outer();${prefix?"await ":""}g.next();return (${prefix?"await ":""}g.next()).value`;
  const snapshots:RunSnapshot[]=[];
  let ticks=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>++ticks);
  try{
    expect(await run(source,{snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined;},
      async write(snapshot){snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async delete(){}
    }})).toMatchObject({ok:true,returnValue:7});
  }finally{clock.mockRestore();}
  expect(snapshots.some(snapshot=>Object.values(snapshot.heap??{}).some((node:any)=>
    Object.values(node.expressionStates??{}).some((state:any)=>state.kind==="yield-delegate"&&state.call)))).toBe(true);
  for(const snapshot of snapshots)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:7});
});

it.each(["", "async "])("captures successive checkpoints inside a %sdelegated method",async prefix=>{
  const source=`${prefix}function* inner(){mark(1);mark(2);yield 7}${prefix}function* outer(){yield* inner()}return (${prefix?"await ":""}outer().next()).value`;
  let snapshot;
  for(const stage of [1,2]){
    let reached!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const active=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<stage)throw new Error("Repeated delegated work");
      if(value===stage)reached();
    },"re-issue")}});
    await Promise.race([ready,active.then(()=>{throw new Error("Completed before checkpoint");})]);
    try{await active.pause();snapshot=JSON.parse(await dump(active));}
    finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:7});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated delegated work");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:7});
});

it.each(["return","throw","missing-throw"])("retains the already-read %s getter",async method=>{
  const key=method==="missing-throw"?"return":method;
  const source=`let reads=0;const iterator={next(){return {value:1,done:false}},get ${key}(){reads++;return function(value){mark();return {value,done:true}}},[Symbol.iterator](){return this}};function* outer(){return yield* iterator}const g=outer();g.next();let result;try{result=g.${method==="return"?"return":"throw"}(7).value}catch(error){result=error instanceof TypeError?7:0}return [result,reads]`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[7,1]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated delegated work");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[7,1]});
});

it.each([false,true])("transitions delegated CPU work into a host await (adapter=%s)",async adapter=>{
  const source=`const iterator={${adapter?"":"async "}next(){mark();${adapter?"return {value:wait(),done:true}":"const value=await wait();return {value,done:true}"}},[Symbol.${adapter?"iterator":"asyncIterator"}](){return this}};async function* outer(){return yield* iterator}return (await outer().next()).value`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue"),wait:declareHostOperation(()=>7,"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  let finish!:(value:number)=>void;
  const mark=declareHostOperation(()=>{throw new Error("Repeated delegated work");},"re-issue");
  const restored=run(source,{snapshot,bindings:{mark,wait:declareHostOperation(()=>new Promise<number>(resolve=>{finish=resolve;}),"re-issue")}});
  try{snapshot=JSON.parse(await dump(restored));}
  finally{finish(7);expect(await restored).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{mark,wait:declareHostOperation(()=>7,"re-issue")}}))
    .toMatchObject({ok:true,returnValue:7});
});
