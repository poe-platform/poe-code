import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "Promise.resolve then getter", source: "let n=0;const value={get then(){n++;mark();return undefined;}};await Promise.resolve(value);return n;", expected:1},
  {name: "Promise executor", source: "let n=0;return await new Promise(resolve=>{n++;mark();resolve(n);});", expected:1},
  {name: "resolver then getter", source: "let n=0;const value={get then(){n++;mark();return undefined;}};await new Promise(resolve=>resolve(value));return n;", expected:1},
  {name: "self-deleting then getter", source: "let n=0;const value={get then(){n++;delete this.then;mark();return undefined;}};return [await Promise.resolve(value)===value,n];", expected:[true,1]},
  {name: "throwing then getter", source: "const reason={};const value={get then(){mark();throw reason;}};return await Promise.resolve(value).then(()=>false,e=>e===reason);", expected:true},
  {name: "Proxy then lookup", source: "let n=0;const value=new Proxy({},{get(t,k){if(k==='then'){n++;mark();}return undefined;}});return [await Promise.resolve(value)===value,n];", expected:[true,1]},
  {name: "reentrant resolver", source: "const c=Promise.withResolvers();const value={get then(){mark();c.resolve(99);c.reject(88);return undefined;}};c.resolve(value);return await c.promise===value;", expected:true},
  {name: "bound resolver", source: "const c=Promise.withResolvers();const value={get then(){mark();return undefined;}};c.resolve.bind(null)(value);return await c.promise===value;", expected:true},
  {name: "Proxy resolver", source: "const c=Promise.withResolvers();const value={get then(){mark();return undefined;}};new Proxy(c.resolve,{})(value);return await c.promise===value;", expected:true},
  {name: "then getter returning method", source: "let n=0;const value={get then(){n++;mark();return resolve=>resolve(7);}};return [await Promise.resolve(value),n];", expected:[7,1]},
  {name: "Promise constructor getter", source: "const p=Promise.resolve(7);Object.defineProperty(p,'constructor',{get(){mark();return Promise;}});return Promise.resolve(p)===p;", expected:true},
  {name: "subclass resolution", source: "let n=0;class P extends Promise{};const value={get then(){if(++n===1)mark();return undefined;}};const p=P.resolve(value);return [await p===value,p instanceof P,n];", expected:[true,true,2]},
  {name: "then method after getter", source: "let n=0;const value={get then(){n++;return resolve=>{mark();resolve(n);};}};return await Promise.resolve(value);", expected:1},
  {name: "custom capability constructor", source: "function P(exec){mark();exec(v=>{this.value=v;},()=>{});}return Promise.resolve.call(P,7).value;", expected:7},
  {name: "custom capability resolver", source: "function P(exec){exec(v=>{mark();this.value=v;},()=>{});}return Promise.resolve.call(P,7).value;", expected:7},
])("retains $name across checkpoint and restore", async ({source,expected}) => {
  const entered=Promise.withResolvers<void>();
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,original.then(()=>{throw new Error("Missing promise checkpoint");})]);
  let snapshot;
  try {await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
  for (let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated promise work");}}}))
      .toMatchObject({ok:true,returnValue:expected});
});

it.each(["missing resolution", "wrong promise", "missing value", "missing frame state", "wrong frame operation", "wrong resolver owner"])("rejects inconsistent resolution state: %s", async change => {
  const source="const other=Promise.withResolvers();const value={get then(){mark();return undefined;}};return await Promise.resolve(value)===value;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  const frame=Object.values(snapshot.heap).find((v:any)=>v.kind==="reflection-frame"&&v.operation==="Promise.fulfill") as any;
  const progress=snapshot.heap[frame.state.id].entries;
  const owner=snapshot.heap[progress.promise.id];
  if(change==="missing resolution")delete owner.resolution;
  else if(change==="missing value")delete progress.value;
  else if(change==="missing frame state")frame.state={kind:"undefined"};
  else if(change==="wrong frame operation")frame.operation="Promise.resolve";
  else if(change==="wrong resolver owner") {
    const frameId=Number(Object.entries(snapshot.heap).find(([,v])=>v===frame)![0]);
    const caller=Object.values(snapshot.heap).find((v:any)=>v.call?.frame?.id===frameId) as any;
    const [id]=Object.entries(snapshot.heap).find(([,v]:[string,any])=>v.kind==="promise-resolver"&&v.action==="fulfilled"&&v.promise.id!==progress.promise.id)!;
    caller.call.callee={kind:"ref",id:Number(id)};
  }
  else {
    const [id]=Object.entries(snapshot.heap).find(([id,v]:[string,any])=>v.kind==="pending-promise"&&Number(id)!==progress.promise.id)!;
    progress.promise={kind:"ref",id:Number(id)};
  }
  const {restore}=await import("./restore.js");
  expect(()=>restore(snapshot,{source})).toThrow();
});

it("resumes successive checkpoints within one resolution getter", async () => {
  const source="let n=0;const c=Promise.withResolvers();const value={get then(){n++;mark(1);c.resolve(99);n++;mark(2);return resolve=>resolve(7);}};c.resolve(value);return [await c.promise,n];";
  let snapshot;
  for(const point of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<point)throw new Error("Repeated getter work");
      if(n===point)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing getter checkpoint");})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[7,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated getter work");}}}))
    .toMatchObject({ok:true,returnValue:[7,2]});
});
