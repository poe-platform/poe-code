import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name:"before resolve",source:"let n=0;return await new Promise(resolve=>{n++;mark();resolve(n);});",expected:1},
  {name:"after resolve",source:"let n=0;const p=new Promise(resolve=>{resolve(7);n++;mark();n++;});return [await p,n];",expected:[7,2]},
  {name:"after reject",source:"let n=0;try{await new Promise((resolve,reject)=>{reject(7);n++;mark();n++;});}catch(e){return [e,n];}",expected:[7,2]},
  {name:"executor throws",source:"let n=0;try{await new Promise(()=>{n++;mark();throw new TypeError('executor');});}catch(e){return [e.name,n];}",expected:["TypeError",1]},
  {name:"executor rejection identity",source:"const reason={value:7};return await new Promise(()=>{mark();throw reason;}).then(()=>false,e=>e===reason);",expected:true},
  {name:"executor Promise rejection identity",source:"const reason=new Promise(()=>{});return await new Promise(()=>{mark();throw reason;}).then(()=>false,e=>e===reason);",expected:true},
  {name:"bound executor",source:"function executor(x,resolve){mark();resolve(this.n+x);}return await new Promise(executor.bind({n:3},4));",expected:7},
  {name:"proxy executor",source:"const executor=new Proxy(resolve=>resolve(7),{apply(t,r,a){mark();return Reflect.apply(t,r,a);}});return await new Promise(executor);",expected:7},
  {name:"Promise subclass",source:"class P extends Promise{}const p=new P(resolve=>{mark();resolve(7);});return [await p,p instanceof P,Object.getPrototypeOf(p)===P.prototype];",expected:[7,true,true]},
  {name:"async executor prefix",source:"let n=0;const p=new Promise(async resolve=>{n++;mark();await 0;resolve(n);});return await p;",expected:1},
  {name:"async executor after await",source:"let n=0;return await new Promise(async resolve=>{await 0;n++;mark();resolve(n);});",expected:1},
  {name:"nested executor",source:"return await new Promise(resolve=>{new Promise(inner=>{mark();inner(7);}).then(resolve);});",expected:7},
])("resumes the $name Promise constructor frame", async ({source,expected}) => {
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing executor checkpoint");})]);
  let snapshot;
  try {await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for(let cycle=0;cycle<2;cycle++) {
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated executor work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
  }
});

it("retains resolver identities across successive executor checkpoints", async () => {
  const source="let saved;const p=new Promise(resolve=>{saved=resolve;mark(1);resolve(7);mark(2);saved(99);});return await p;";
  let snapshot;
  for(const point of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated executor work");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing executor checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated executor work");}}}))
    .toMatchObject({ok:true,returnValue:7});
});

it("preserves prototype lookup before the executor across successive checkpoints", async () => {
  const source=`const events=[];const New=(function(){}).bind(null);
    Object.defineProperty(New,'prototype',{get(){events.push('prototype');mark(1);return Promise.prototype;}});
    const p=Reflect.construct(Promise,[resolve=>{events.push('executor');mark(2);resolve(7);}],New);
    return [await p,events,Object.getPrototypeOf(p)===Promise.prototype];`;
  let snapshot;
  for(const point of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated construction work");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing constructor checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,["prototype","executor"],true]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated construction work");}}}))
    .toMatchObject({ok:true,returnValue:[7,["prototype","executor"],true]});
});

it.each(["missing state","empty executor state","missing resolver","wrong promise","reversed resolvers","not constructing"])("rejects a Promise constructor checkpoint with $0", async change => {
  const source="const other=Promise.withResolvers();return await Reflect.construct(Promise,[resolve=>{mark();resolve(7);}]);";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:7});}
  const frame=Object.values(snapshot.heap).find((value:any)=>value.kind==="reflection-frame"&&value.operation==="Promise.create") as any;
  if(change==="missing state")frame.state={kind:"undefined"};
  else if(change==="empty executor state")snapshot.heap[frame.state.id].entries={};
  else if(change==="not constructing") {
    const owner=Object.values(snapshot.heap).find((value:any)=>value.call?.frame?.id===Number(Object.entries(snapshot.heap).find(([,value])=>value===frame)![0])) as any;
    delete owner.call.construct;
  }
  else {
    const state=snapshot.heap[frame.state.id].entries;
    if(change==="missing resolver")delete state.resolve;
    else if(change==="reversed resolvers")[state.resolve,state.reject]=[state.reject,state.resolve];
    else {
      const [id]=Object.entries(snapshot.heap).find(([id,value]:[string,any])=>value.kind==="pending-promise"&&Number(id)!==state.promise.id)!;
      state.promise={kind:"ref",id:Number(id)};
    }
  }
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it.each(["new Promise(()=>{})", "({value:7})"])("preserves executor rejection identity for %s", async reason => {
  const source=`const reason=${reason};return await new Promise(()=>{throw reason;}).then(()=>false,e=>e===reason);`;
  expect(await run(source)).toMatchObject({ok:true,returnValue:true});
});
