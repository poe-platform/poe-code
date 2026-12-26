import {expect,it,vi} from "vitest";
import {run,dump,declareHostOperation,Budget} from "./index.js";

it.each([
  {name:'array',source:'function* values(){yield 1;mark();yield 2}return [0,...values(),3]'},
  {name:'call',source:'function* values(){yield 1;mark();yield 2}function collect(...args){return args}return collect(0,...values(),3)'},
  {name:'member call',source:'function* values(){yield 1;mark();yield 2}const target={collect(...args){return args}};return target.collect(0,...values(),3)'},
  {name:'builtin call',source:'function* values(){yield 1;mark();yield 2}return Array.of(0,...values(),3)'},
  {name:'array builtin',source:'function* values(){yield 1;mark();yield 2}const out=[0];out.push(...values(),3);return out'},
  {name:'constructor',source:'function* values(){yield 1;mark();yield 2}class Values{constructor(...args){this.args=args}}return new Values(0,...values(),3).args'},
  {name:'super arguments',source:'function* values(){yield 1;mark();yield 2}class Base{constructor(...args){this.args=args}}class Values extends Base{constructor(){super(0,...values(),3)}}return new Values().args'},
  {name:'ordinary method',source:'let index=0;const iterator={next(){if(index===1)mark();return index<2?{value:++index,done:false}:{done:true}},[Symbol.iterator](){return this}};return [0,...iterator,3]'},
  {name:'nested spread',source:'function* inner(){mark();yield 1}function* values(){yield [...inner()][0];yield 2}return [0,...values(),3]'},
  {name:'optional member',source:'function* values(){yield 1;mark();yield 2}const target={collect(...args){return args}};return target?.collect?.(0,...values(),3)'},
  {name:'multiple spreads',source:'function* values(){yield 1;mark();yield 2}return [...[0],...values(),...[3]]'},
  {name:'method receiver',source:'function* values(){yield 1;mark();yield 2}const target={zero:0,collect(...args){return [this.zero,...args]}};return target.collect(...values(),3)'},
])("retains the iterator caller during $name spread",async({source})=>{
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),'re-issue')}});
  await Promise.race([ready,original.then(()=>{throw new Error('Completed before spread checkpoint');})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[0,1,2,3]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated spread work');},'re-issue')}}))
    .toMatchObject({ok:true,returnValue:[0,1,2,3]});
});


it("keeps completed lookups, arguments, and iterator values across successive checkpoints",async()=>{
  const source=`let reads=0,index=0;const target={get collect(){reads++;return (...args)=>[args,reads]}};
    const iterator={get next(){reads++;return function(){if(index===1)mark(1);if(index===2)mark(2);return index<3?{value:index++,done:false}:{done:true}}},get [Symbol.iterator](){reads++;return function(){return this}}};
    return target.collect((reads++,0),...iterator,3)`;
  let snapshot;
  for(const stage of [1,2]){
    let reached!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const active=run(source,{snapshot,bindings:{mark:declareHostOperation((value:number)=>{
      if(value<stage)throw new Error("Repeated spread work");
      if(value===stage)reached();
    },"re-issue")}});
    await Promise.race([ready,active.then(()=>{throw new Error("Completed before spread checkpoint");})]);
    try{await active.pause();snapshot=JSON.parse(await dump(active));}
    finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:[[0,0,1,2,3],4]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated spread work");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[[0,0,1,2,3],4]});
});

it("retains collected spread data and only charges remaining computation",async()=>{
  const source='function* values(){let sum=0;for(let i=0;i<1000;i++)sum+=i;yield "x".repeat(8000);mark();yield sum}return [...values()].map(value=>typeof value==="string"?value.length:value)';
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue")};
  const original=run(source,{bindings});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[8000,499500]});}
  expect(await run(source,{snapshot,bindings,budget:new Budget({maxSteps:100})})).toMatchObject({ok:true,returnValue:[8000,499500]});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});

it.each(["throw new TypeError('stop')", "return 42"])("preserves abrupt iterator completion: %s",async completion=>{
  const source=`let closed=false;const iterator={next(){mark();${completion}},return(){closed=true;return {done:true}},[Symbol.iterator](){return this}};try{[...iterator]}catch(error){return [error instanceof TypeError,closed]}`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,false]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated spread work");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[true,false]});
});

it("restores every scheduled spread checkpoint",async()=>{
  const {serializeSafeJSSnapshot}=await import("./snapshot/dump-format.js");
  const source='function* values(){yield 1;yield 2}const target={collect(...args){return args}};return target.collect(0,...values(),3)';
  const snapshots:import("./run.js").RunSnapshot[]=[];
  let ticks=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>++ticks);
  try{
    expect(await run(source,{snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined},
      async write(snapshot){snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)))},
      async delete(){}
    }})).toMatchObject({ok:true,returnValue:[0,1,2,3]});
  }finally{clock.mockRestore();}
  expect(snapshots.some(snapshot=>Object.values(snapshot.heap??{}).some((node:any)=>
    Object.values(node.expressionStates??{}).some((state:any)=>state.kind==="spread"&&state.call)))).toBe(true);
  for(const snapshot of snapshots)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[0,1,2,3]});
});

it("requires a matching spread iterator caller",async()=>{
  const source='function* values(){mark();yield 7}return [...values()]';
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const bindings={mark:declareHostOperation(()=>reached(),"re-issue")};
  const original=run(source,{bindings});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[7]});}
  const {restore}=await import('./restore.js');
  for(const mutate of [
    (state:any)=>{delete state.call},
    (state:any)=>{state.iterator.async=true},
    (state:any)=>{state.call.thisValue=state.values},
    (state:any)=>{state.call.callee=state.call.thisValue},
    (state:any)=>{delete state.call.frame},
    (state:any,changed:any)=>{changed.heap[state.call.args.id].items=[8]},
    (state:any,changed:any)=>{changed.heap[state.call.frame.id].expressionStates={1:structuredClone(state)}}
  ]){
    const changed=structuredClone(snapshot);
    const owner=Object.values(changed.heap).find((node:any)=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='spread')) as any;
    const state=Object.values(owner.expressionStates).find((state:any)=>state.kind==='spread');
    mutate(state,changed);
    expect(()=>restore(changed,{source}),String(mutate)).toThrow();
  }
});

it.each([
  {name:"push",source:'function* values(){yield 1;mark();yield 2}const proto=[];const obj={length:0,__proto__:proto,add(){return super.push(...values(),3)}};return [obj.add(),Object.hasOwn(obj,"0"),proto.length]',expected:[3,true,0]},
  {name:"slice",source:'function* values(){mark();yield 0}const obj={0:"own",length:1,__proto__:["proto"],read(){return super.slice(...values())}};return obj.read()',expected:["own"]}
])("preserves the super receiver for array $name with spread",async({source,expected})=>{
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated spread work");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});
