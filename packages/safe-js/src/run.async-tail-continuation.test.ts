import {expect,it,vi} from "vitest";
import {declareHostOperation,dump,restore,run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name:"async body",body:"async function work(){await Promise.resolve();mark();return 7}return await work()",expected:7},
  {name:"concise sequence",body:"const work=async()=>(await Promise.resolve(),mark(),42);return await work()",expected:42},
  {name:"concise binary",body:"const work=async()=>3+(await Promise.resolve(),mark(),4);return await work()",expected:7},
  {name:"concise array",body:"const work=async()=>[1,(await Promise.resolve(),mark(),2)];return await work()",expected:[1,2]},
  {name:"concise object key",body:"const work=async()=>({[(await Promise.resolve(),mark(),'x')]:7});return (await work()).x",expected:7},
  {name:"nested arrow expression",body:"const work=async()=>(await Promise.resolve(),mark(),()=>42);return (await work())()",expected:42},
  {name:"nested function expression",body:"const work=async()=>(await Promise.resolve(),mark(),function(){return 42});return (await work())()",expected:42},
  {name:"synchronous nested arrow",body:"const work=()=>(mark(),()=>42);return work()()",expected:42},
  {name:"indirect async call",body:"async function work(){await Promise.resolve();mark();return 7}return await work.call(null)",expected:7},
  {name:"nested call",body:"function child(){mark();return 7}async function work(){await Promise.resolve();return child()}return await work()",expected:7},
  {name:"rejected await and finally",body:"async function work(){try{await Promise.reject('first')}catch(e){mark();throw new TypeError(e)}finally{events.push('finally')}}try{await work()}catch(e){return [e.name,e.message,events]}",expected:["TypeError","first",["finally"]]},
])("restores a pause after await: $name",async({body,expected})=>{
  const source=`const events=[];${body}`;
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await Promise.race([ready,original.then(()=>{throw new Error("Completed before async checkpoint");})]);
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
      throw new Error("Completed async body repeated");
    },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
});


it("preserves a pending host callback after its await and before its return",async()=>{
  const source="return await invoke(async()=>{await Promise.resolve();mark();return 7})";
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const invoke=declareHostOperation(async(callback:()=>Promise<number>)=>await callback(),"re-issue");
  const original=run(source,{bindings:{invoke,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  expect(await run(source,{snapshot,bindings:{invoke,mark:declareHostOperation(()=>{
    throw new Error("Completed callback body repeated");
  },"re-issue")}})).toMatchObject({ok:true,returnValue:7});
});

it("checkpoints successive resumed async jobs without repeating completed iterations",async()=>{
  const source="const events=[];async function work(){for(let n=1;n<=3;n++){await Promise.resolve();mark(n);events.push(n)}return events}return await work()";
  let snapshot;
  for(let stage=1;stage<=3;stage++){
    let reached!:()=>void;
    const ready=new Promise<void>(resolve=>{reached=resolve;});
    const original=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      expect(n).toBeGreaterThanOrEqual(stage);if(n===stage)reached();
    },"re-issue")}});
    await Promise.race([ready,original.then(()=>{throw new Error("Completed before checkpoint");})]);
    try{await original.pause();snapshot=JSON.parse(await dump(original));}
    finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[1,2,3]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Iteration repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[1,2,3]});
});

it("retains competing async job order around the saved statement",async()=>{
  const source="const events=[];async function work(n){events.push('prefix'+n);await Promise.resolve();if(n===1)mark();events.push('tail'+n);return n}const a=work(1),b=work(2);return [await Promise.all([a,b]),events]";
  const expected=[[1,2],["prefix1","prefix2","tail1","tail2"]];
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Tail repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("reads the previous root checkpoint location",async()=>{
  const source="mark();return 7";
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  const root=Object.values(snapshot.heap).find((value:any)=>value.executionRoot&&value.checkpoint) as any;
  expect(root).toBeDefined();root.executionRoot.checkpoint=true;delete root.checkpoint;
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Statement repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:7});
});


it.each([
  {name:"statement body",source:"async function work(){const a=1;await Promise.resolve();const b=2;return a+b}return await work()",expected:3},
  {name:"curried arrow",source:"const work=async()=>x=>x+1;return (await work())(41)",expected:42},
  {name:"nested async arrow",source:"const work=async()=>async()=>42;return await (await work())()",expected:42}
])("restores every scheduled async body checkpoint: $name",async({name,source,expected})=>{
  const snapshots:RunSnapshot[]=[];
  let ticks=0;
  const now=vi.spyOn(Date,"now").mockImplementation(()=>++ticks);
  try{
    expect(await run(source,{snapshotIntervalMs:1,snapshotBackend:{
      async read(){return undefined;},
      async write(snapshot){snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async delete(){}
    }})).toMatchObject({ok:true,returnValue:expected});
  }finally{now.mockRestore();}
  expect(snapshots.some(snapshot=>Object.values(snapshot.heap??{}).some((value:any)=>
    (value.checkpoint || (name !== "statement body" && value.syncFrame))&&value.asyncFunction&&!value.executionRoot))).toBe(true);
  for(const snapshot of snapshots)
    expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:expected});
});

it("preserves a foreign async body's allocation realm after checkpoint",async()=>{
  const owner=await run("async function work(mark){await Promise.resolve();mark();return [[],new TypeError('foreign')]}work.arrayPrototype=Array.prototype;work.errorPrototype=TypeError.prototype;return work");
  expect(owner.ok).toBe(true);
  const source="const [array,error]=await foreign(mark);return [Object.getPrototypeOf(array)===foreign.arrayPrototype,Object.getPrototypeOf(error)===foreign.errorPrototype]";
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{foreign:owner.returnValue,mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[true,true]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Foreign body repeated");},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[true,true]});
});


it.each(["await-as-checkpoint","finished-driver"])("rejects an inconsistent async checkpoint: %s",async mutation=>{
  const source="async function work(){await Promise.resolve();mark();return 7}return await work()";
  let reached!:()=>void;
  const ready=new Promise<void>(resolve=>{reached=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>reached(),"re-issue")}});
  await ready;
  let snapshot;
  try{await original.pause();snapshot=JSON.parse(await dump(original));}
  finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:7});}
  if(mutation==="await-as-checkpoint"){
    const root=Object.values(snapshot.heap).find((value:any)=>value.executionRoot) as any;
    root.checkpoint=true;
  }else{
    const driver=Object.values(snapshot.heap).find((value:any)=>value.kind==="async-function-driver"&&snapshot.heap[value.generator.id]?.checkpoint) as any;
    driver.phase="done";
  }
  expect(()=>restore(snapshot,{source})).toThrow();
});
