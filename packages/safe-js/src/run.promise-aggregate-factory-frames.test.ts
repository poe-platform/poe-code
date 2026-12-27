import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"capability constructor", source:"let n=0;function C(exec){n++;mark();return new Promise(exec);}C.resolve=x=>Promise.resolve(x);return [await Promise.all.call(C,[7]),n];", expected:[[7],1]},
  {name:"resolve getter", source:"let n=0;const resolve=Promise.resolve;Object.defineProperty(Promise,'resolve',{get(){n++;mark();return resolve;}});return [await Promise.all([7]),n];", expected:[[7],1]},
  {name:"iterator factory", source:"let n=0;const values={[Symbol.iterator](){n++;mark();return [7][Symbol.iterator]();}};return [await Promise.all(values),n];", expected:[[7],1]},
  {name:"iterator next", source:"let n=0;const values={[Symbol.iterator](){return this;},next(){n++;if(n===1)mark();return {value:7,done:n>1};}};return [await Promise.all(values),n];", expected:[[7],2]},
  {name:"iterator method getter", source:"let n=0;const values={get [Symbol.iterator](){n++;mark();return function(){return [7][Symbol.iterator]();};}};return [await Promise.all(values),n];", expected:[[7],1]},
  {name:"iterator next getter", source:"let n=0;const values={[Symbol.iterator](){return this;},get next(){n++;mark();let i=0;return ()=>({value:7,done:i++>0});}};return [await Promise.all(values),n];", expected:[[7],1]},
  {name:"iterator done getter", source:"let n=0;const values={[Symbol.iterator](){let i=0;return {next(){return i++?{done:true}:{value:7,get done(){n++;mark();return false;}};}};}};return [await Promise.all(values),n];", expected:[[7],1]},
  {name:"iterator value getter", source:"let n=0;const values={[Symbol.iterator](){let i=0;return {next(){return i++?{done:true}:{done:false,get value(){n++;mark();return 7;}};}};}};return [await Promise.all(values),n];", expected:[[7],1]},
  {name:"entry resolver", source:"let n=0;Promise.resolve=x=>{n++;mark();return new Promise(r=>r(x));};return [await Promise.all([7]),n];", expected:[[7],1]},
  {name:"entry then getter", source:"let n=0;Promise.resolve=x=>({get then(){n++;mark();return r=>r(x);}});return [await Promise.all([7]),n];", expected:[[7],1]},
  {name:"entry then call", source:"let n=0;Promise.resolve=x=>({then(r){n++;mark();r(x);}});return [await Promise.all([7]),n];", expected:[[7],1]},
  {name:"iterator close getter", source:"let n=0;Promise.resolve=()=>{throw 7;};const values={[Symbol.iterator](){return this;},next(){return {value:1,done:false};},get return(){n++;mark();return ()=>{n++;return {};};}};try{await Promise.all(values);}catch(e){return [e,n];}", expected:[7,2]},
  {name:"iterator close call", source:"let n=0;Promise.resolve=()=>{throw 7;};const values={[Symbol.iterator](){return this;},next(){return {value:1,done:false};},get return(){n++;return ()=>{n++;mark();return {};};}};try{await Promise.all(values);}catch(e){return [e,n];}", expected:[7,2]},
  {name:"abrupt aggregate resolver", source:"let n=0;function C(exec){return new Promise((resolve,reject)=>exec(resolve,value=>{n++;mark();reject(value);}));}C.resolve=()=>{throw 7;};try{await Promise.all.call(C,[1]);}catch(e){return [e,n];}", expected:[7,1]},
  {name:"empty aggregate resolver", source:"let n=0;function C(exec){return new Promise((resolve,reject)=>exec(value=>{n++;mark();resolve(value);},reject));}C.resolve=Promise.resolve;return [await Promise.all.call(C,[]),n];", expected:[[],1]}
])("retains the aggregate factory's $name across checkpoints",async({source,expected})=>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing aggregate checkpoint");})]);
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  expect(Object.values(snapshot.heap).some((node:any)=>node.kind==="reflection-frame"&&node.operation==="Promise.all")).toBe(true);
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated aggregate factory work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});


it.each(["all", "allSettled", "race", "any"])("retains Promise.%s inputs across successive iterator checkpoints",async method=>{
  const source=`let n=0;const input={[Symbol.iterator](){return this;},next(){n++;if(n<3)mark(n);return {done:n===3,value:n};}};return [await Promise.${method}(input),n];`;
  const expected=[method==="all"?[1,2]:method==="allSettled"?[{status:"fulfilled",value:1},{status:"fulfilled",value:2}]:1,3];
  let snapshot;
  for(const point of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated aggregate input");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing aggregate checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated aggregate input");}}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["phase", "calling step", "aggregate method", "missing aggregate", "missing iterator", "iterator kind", "iterator next", "entry state", "orphan active aggregate"])("rejects inconsistent aggregate factory %s", async change=>{
  const source="let n=0;const values={[Symbol.iterator](){return this;},next(){n++;if(n===1)mark();return {done:n>1,value:7};}};return await Promise.all(values);";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7]});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Promise.all") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  if(change==="phase")progress.phase="finished";
  else if(change==="calling step")progress.phase="step";
  else if(change==="aggregate method")snapshot.heap[frame.aggregate.id].method="any";
  else if(change==="missing aggregate")delete frame.aggregate;
  else if(change==="missing iterator")delete progress.iterator;
  else if(change==="iterator kind")snapshot.heap[progress.iterator.id].entries.kind="unsupported";
  else if(change==="iterator next")snapshot.heap[progress.iterator.id].entries.next=7;
  else if(change==="entry state")progress.entry=7;
  else {
    const id=Math.max(...Object.keys(snapshot.heap).map(Number))+1;
    snapshot.heap[id]=structuredClone(snapshot.heap[frame.aggregate.id]);
  }
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it.each(["executor argument", "settlement value", "settlement resolver"])("rejects inconsistent aggregate %s ownership", async change=>{
  const source=change==="executor argument"
    ? "function C(executor){mark();return new Promise(executor);}C.resolve=Promise.resolve;return await Promise.all.call(C,[]);"
    : "function C(executor){return new Promise((resolve,reject)=>executor(value=>{mark();resolve(value);},reject));}C.resolve=Promise.resolve;return await Promise.all.call(C,[]);";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[]});}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Promise.all") as any;
  if(change==="executor argument")snapshot.heap[frame.call.args.id].items[0]={kind:"undefined"};
  else if(change==="settlement value")snapshot.heap[frame.state.id].entries.value={kind:"undefined"};
  else snapshot.heap[frame.aggregate.id].capability.resolve=snapshot.heap[frame.aggregate.id].capability.reject;
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});
