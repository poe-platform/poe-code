import {expect, it, onTestFinished, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump} from "./dump.js";
import {run} from "./run.js";
import {Budget} from "./interp/budget.js";
import type {SerializedSnapshot} from "./snapshot/serialize.js";

it.each([undefined,"after-prefix"] as const)("closes a quiescent restored classic import and releases its frame (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const sourceResolver=(id:string)=>({id,source:'console.log("prefix");await new Promise(()=>{});'});
  const original=createRealm({classicScripts:true,callbackScheduling,sourceResolver,sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate('void import("dep");0;').catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sourceResolver});
  try {expect(await restored.evaluate('1;')).toMatchObject({ok:true,returnValue:1});}
  finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
  expect([...budget.retainedValues()]).toEqual([]);
});

it.each([undefined,"after-prefix"] as const)("joins completed module restoration before unpaused recapture (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({callbackScheduling,sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate('console.log("prefix");export const value=42;',
    {sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const restored=createRealm({snapshot});
  try {
    const captured=JSON.parse(await dump(restored));
    const graph=Object.values(captured.heap as SerializedSnapshot["heap"]).find(value=>value.kind === "source-module-graph")!;
    expect(graph.records.find(record=>record.id === "entry")!.completed).toBe(true);
    expect(graph.entryGroup).toBeUndefined();
    expect(graph.groups).toBeUndefined();
  } finally {await restored.close();}
});

it.each([undefined,"after-prefix"] as const)("joins detached classic imports for cold capture and cleanup (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const sourceResolver=(id:string)=>({id,source:'console.log("prefix");throw new Error("dependency failed");'});
  const original=createRealm({classicScripts:true,callbackScheduling,sourceResolver,sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate('void import("dep");0;').catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sourceResolver});
  try {await expect(dump(restored)).rejects.toMatchObject({name:"UnhandledRejectionError"});}
  finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
  expect([...budget.retainedValues()]).toEqual([]);
});

it.each(["script","module","import"])("closes a cold paused restored %s without executing its remaining body", async kind => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const body='console.log("prefix");console.log("after");';
  const sourceResolver=(id:string)=>({id,source:body});
  const original=createRealm({classicScripts:kind === "import",sourceResolver,sink:{log,error:vi.fn()}});
  const execution=original.evaluate(kind === "import" ? 'void import("dep");' : body,
    kind === "module" ? {sourceType:"module",filename:"entry"} : {}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  expect(log.mock.calls).toEqual([["prefix"]]);
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot,sourceResolver,sink:{log,error:vi.fn()}});
    try {await restored.pause();snapshot=JSON.parse(await dump(restored));}
    finally {await restored.close();}
    expect(log.mock.calls).toEqual([["prefix"]]);
  }
  const restored=createRealm({snapshot,sourceResolver,sink:{log,error:vi.fn()}});
  try {await restored.evaluate('0;');expect(log.mock.calls).toEqual([["prefix"],["after"]]);}
  finally {await restored.close();}
});

it.each([0,4,5].flatMap(ticks => ([undefined,"after-prefix"] as const).map(callbackScheduling => ({ticks,callbackScheduling}))))("captures a paused checkpoint during module preparation ($ticks microtasks, $callbackScheduling)", async ({ticks,callbackScheduling}) => {
  const source = 'globalThis.prepared=42;export const answer=42;';
  const original=createRealm({callbackScheduling});
  const execution=original.evaluate(source, {sourceType:"module",filename:"entry"}).catch(error=>error);
  let captured:unknown;
  try {
    for(let index=0;index<ticks;index++) await Promise.resolve();
    await original.pause();captured=await dump(original).catch(error=>error);
  } finally {original.resume();await execution;await original.close();}
  expect(captured).toBeTypeOf("string");
  const sourceResolver=vi.fn((id:string)=>({id,source}));
  const restored=createRealm({snapshot:JSON.parse(captured as string),sourceResolver});
  try {
    expect(await restored.evaluate('return prepared;')).toMatchObject({ok:true,returnValue:42});
    expect(sourceResolver).not.toHaveBeenCalled();
    expect(await restored.evaluate('import {answer} from "entry";export {answer};',
      {sourceType:"module",filename:"next"})).toMatchObject({ok:true,returnValue:{answer:42}});
  } finally {await restored.close();}
});

it("retains queued module preparation through cold paused restores without executing its body", async () => {
  const log=vi.fn();
  const original=createRealm({callbackScheduling:"after-prefix",sink:{log,error:vi.fn()}});
  const execution=original.evaluate('console.log("body");globalThis.prepared=42;export const answer=42;',
    {sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  expect(log).not.toHaveBeenCalled();
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot,sink:{log,error:vi.fn()}});
    try {await restored.pause();snapshot=JSON.parse(await dump(restored));}
    finally {await restored.close();}
    expect(log).not.toHaveBeenCalled();
  }
  const restored=createRealm({snapshot,sink:{log,error:vi.fn()}});
  try {expect(await restored.evaluate('return prepared;')).toMatchObject({ok:true,returnValue:42});}
  finally {await restored.close();}
  expect(log.mock.calls).toEqual([["body"]]);
});

it.each([undefined,"after-prefix"] as const)("resumes a realm's module preparation after its step budget expires (%s)", async callbackScheduling => {
  const original=createRealm({callbackScheduling,budget:new Budget({maxSteps:1})});
  let snapshot;
  try {
    await expect(original.evaluate('globalThis.prepared=42;export const answer=42;',
      {sourceType:"module",filename:"entry"})).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot=JSON.parse(await dump(original,{onFailure:"checkpoint"}));
  } finally {await original.close();}
  const restored=createRealm({snapshot});
  try {expect(await restored.evaluate('return prepared;')).toMatchObject({ok:true,returnValue:42});}
  finally {await restored.close();}
});

it.each([false,true])("captures a run paused during module preparation (extensions=%s)", async extensions => {
  const source='export const answer=42;';
  const options={sourceType:"module" as const,...(extensions ? {extensions:[]} : {})};
  const execution=run(source,options);
  let snapshot;
  try {await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally {execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:{answer:42}});}
  expect(await run(source,{...options,snapshot})).toMatchObject({ok:true,returnValue:{answer:42}});
});

it.each([false,true])("preserves the import owner of a queued thenable job (promise created earlier=%s)", async earlier => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const sink={log:()=>entered(),error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:'console.log("owned start");await new Promise(()=>{});'});
  const original=createRealm({classicScripts:true,callbackScheduling:"after-prefix",sourceResolver,sink});
  if (earlier) await original.evaluate('var pending=Promise.withResolvers();');
  const source=`${earlier ? 'pending.resolve' : 'Promise.resolve'}({then(resolve){void import("owned");resolve();}});
    console.log("checkpoint");export const value=42;`;
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {
    await ready;await original.pause();snapshot=JSON.parse(await dump(original));
    expect(Object.values(snapshot.heap as SerializedSnapshot["heap"]).some(value=>value.kind === "thenable-state" && value.queued !== undefined)).toBe(true);
  } finally {await original.close();await execution;}
  ready=new Promise<void>(resolve=>{entered=resolve});
  const restored=createRealm({snapshot,sourceResolver,sink});
  const next=restored.evaluate('1;').catch(error=>error);
  try {
    await ready;await restored.pause();
    const waiting=JSON.parse(await dump(restored));
    const graph=Object.values(waiting.heap as SerializedSnapshot["heap"]).find(value=>value.kind === "source-module-graph")!;
    expect(graph.entryGroup).toBeTypeOf("number");
    expect(graph.imports[0].group).toBe(graph.entryGroup);
  } finally {await restored.close();await next;}
});

it.each(["async", "reaction", "adoption", "rejection", "cleanup"])("preserves a waiting import's completion owner after a detached %s resumes", async kind => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const sink={log:()=>entered(),error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:'console.log("owned start");await new Promise(()=>{});'});
  const source=`let release;const gate=new Promise(resolve=>{release=resolve;});
    ${kind === "async" ? 'void (async()=>{await gate;await import("owned");})();' : kind === "reaction" ? 'void gate.then(()=>{void import("owned");});' : kind === "rejection" ? 'void gate.then(()=>{throw 0;}).catch(()=>import("owned"));' : kind === "cleanup" ? 'void gate.finally(()=>import("owned"));' : 'void gate.then(()=>import("owned"));'}
    console.log("checkpoint");release();export const value=42;`;
  const original=createRealm({callbackScheduling:"after-prefix",sourceResolver,sink});
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {
    await ready;await original.pause();snapshot=JSON.parse(await dump(original));
    ready=new Promise<void>(resolve=>{entered=resolve});
    original.resume();await ready;await original.pause();
    const waiting=JSON.parse(await dump(original));
    const graph=Object.values(waiting.heap as SerializedSnapshot["heap"]).find(value=>value.kind === "source-module-graph")!;
    expect(graph.entryGroup).toBeTypeOf("number");
    expect(graph.imports[0].group).toBe(graph.entryGroup);
  } finally {await original.close();await execution;}
  ready=new Promise<void>(resolve=>{entered=resolve});
  const restored=createRealm({snapshot,sourceResolver,sink});
  const next=restored.evaluate('return 1;').catch(error=>error);
  try {
    await ready;await restored.pause();
    const waiting=JSON.parse(await dump(restored));
    const graph=Object.values(waiting.heap as SerializedSnapshot["heap"]).find(value=>value.kind === "source-module-graph")!;
    expect(graph.entryGroup).toBeTypeOf("number");
    expect(graph.imports[0].group).toBe(graph.entryGroup);
  } finally {await restored.close();await next;}
});

it.each(["async", "reaction", "adoption"])("retains imports started by a suspended %s continuation in the entry group", async kind => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const events:string[]=[];
  const sink={log:(value:unknown)=>{events.push(String(value));if(value === "checkpoint") entered();},error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:id === "owned"
    ? 'console.log("owned start");for(let i=0;i<20;i++)await Promise.resolve();console.log("owned done");'
    : 'export const value=1;'});
  const source=`let release;const gate=new Promise(resolve=>{release=resolve;});
    ${kind === "async" ? 'void (async()=>{await gate;await import("owned");})();' : kind === "reaction" ? 'void gate.then(()=>{void import("owned");});' : 'void gate.then(()=>import("owned"));'}
    console.log("checkpoint");release();await import("other");export const value=42;`;
  const original=createRealm({callbackScheduling:"after-prefix",sourceResolver,sink});
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"});
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {original.resume();await execution;await original.close();}
  expect(events).toEqual(["checkpoint","owned start","owned done"]);
  events.length=0;
  const restored=createRealm({snapshot,sourceResolver,sink});
  try {
    expect(await restored.evaluate('console.log("next");return 1;')).toMatchObject({ok:true,returnValue:1});
    expect(events).toEqual(["owned start","owned done","next"]);
  } finally {await restored.close();}
});

it.each([undefined,"after-prefix"] as const)("restores a paused source module in its realm (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const source='let total=0; for(let i=0;i<100;i++)total+=i; console.log("prefix"); export const answer=total+7;';
  const sourceResolver=(id:string)=>({id,source});
  const original=createRealm({callbackScheduling,sourceResolver,sink:{log,error:vi.fn()}});
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"});
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {
    original.resume(); expect(await execution).toMatchObject({ok:true,returnValue:{answer:4957}});
    await original.close();
  }
  const restored=createRealm({snapshot,sourceResolver,sink:{log,error:vi.fn()}});
  try {
    expect(await restored.evaluate('import {answer} from "entry"; export const result=answer+1;',
      {sourceType:"module",filename:"next"})).toMatchObject({ok:true,returnValue:{result:4958}});
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
  } finally {await restored.close();}
});

it.each(["throw","rejection"])("keeps module %s failures across a cold restored capture", async failure => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const source=`console.log("prefix"); ${failure === "throw" ? 'throw new Error("module failure");' : 'Promise.reject(new Error("module failure")); for(let i=0;i<50;i++);'}`;
  const original=createRealm({sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const restored=createRealm({snapshot});
  let captured:unknown;
  try {captured=await dump(restored).catch(error=>error);}
  finally {await restored.close();}
  const expected=expect.stringContaining(failure === "throw" ? "module failure" : "Unhandled guest promise rejection");
  if (typeof captured!=="string") {expect(captured).toMatchObject({message:expected});return;}
  const again=createRealm({snapshot:JSON.parse(captured)});
  try {await expect(again.evaluate("return 1")).rejects.toMatchObject({message:expected});}
  finally {await again.close();}
});

it.each([undefined,"after-prefix"] as const)("checkpoints a resumed dependency traversal again (%s)", async callbackScheduling => {
  const sources:Record<string,string>={
    before:'console.log("before"); export const a=1;',
    leaf:'console.log("leaf"); let sum=0;for(let i=0;i<100;i++)sum+=i;export const value=sum;',
    after:'console.log("after");',
    entry:'import "before";import {value} from "leaf";import "after";export const result=value+7;'
  };
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const events:string[]=[];
  const sink={log:(value:unknown)=>{events.push(String(value));entered();},error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:sources[id]});
  let realm=createRealm({callbackScheduling,sourceResolver,sink});
  let execution=realm.evaluate(sources.entry,{sourceType:"module",filename:"entry"});
  for(let cycle=0;cycle<2;cycle++) {
    let snapshot;
    try {await ready;await realm.pause();snapshot=JSON.parse(await dump(realm));}
    finally {await realm.close();await execution.catch(()=>undefined);}
    ready=new Promise<void>(resolve=>{entered=resolve});
    realm=createRealm({snapshot,sourceResolver,sink});
    execution=realm.evaluate('import {result} from "entry";export const answer=result;',
      {sourceType:"module",filename:"next"});
  }
  try {
    expect(await execution).toMatchObject({ok:true,returnValue:{answer:4957}});
    expect(events).toEqual(["before","leaf","after"]);
  } finally {await realm.close();}
});

it.each([undefined,"after-prefix"] as const)("resumes a dynamic import during source-module evaluation (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const sources:Record<string,string>={
    entry:'export const answer=(await import("dep")).answer;',
    dep:'console.log("dependency"); export const answer=42;'
  };
  const sourceResolver=(id:string)=>({id,source:sources[id]});
  const original=createRealm({callbackScheduling,sourceResolver,sink:{log,error:vi.fn()}});
  const execution=original.evaluate(sources.entry,{sourceType:"module",filename:"entry"});
  const completed=execution.catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await completed;}
  const restored=createRealm({snapshot,sourceResolver,sink:{log,error:vi.fn()}});
  try {
    expect(await restored.evaluate('import {answer} from "entry";export {answer};',
      {sourceType:"module",filename:"next"})).toMatchObject({ok:true,returnValue:{answer:42}});
    expect(log).toHaveBeenCalledExactlyOnceWith("dependency");
  } finally {await restored.close();}
});

it.each([undefined,"after-prefix"] as const)("resumes a classic script's pending source import (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const sourceResolver=(id:string)=>({id,source:'console.log("dependency");export const answer=42;'});
  const original=createRealm({classicScripts:true,callbackScheduling,sourceResolver,sink:{log,error:vi.fn()}});
  const execution=original.evaluate('var answer=0;import("dep").then(module=>{answer=module.answer});0;',{discardResult:true}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const restored=createRealm({snapshot,sourceResolver,sink:{log,error:vi.fn()}});
  try {
    expect(await restored.evaluate("answer")).toMatchObject({ok:true,returnValue:42});
    expect(log).toHaveBeenCalledExactlyOnceWith("dependency");
  } finally {await restored.close();}
});

it.each([undefined,"after-prefix"] as const)("closes restored module execution and releases its retained state (%s)", async callbackScheduling => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const sink={log:()=>entered(),error:vi.fn()};
  const original=createRealm({callbackScheduling,sink});
  const source='console.log("before");console.log("restored");await new Promise(()=>{});';
  const execution=original.evaluate(source,{sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  ready=new Promise<void>(resolve=>{entered=resolve});
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sink});
  const next=restored.evaluate("return 1").catch(error=>error);
  try {await ready;}
  finally {await restored.close();}
  expect(await next).toMatchObject({message:expect.stringContaining("SafeJS realm is closed")});
  expect(budget.currentDataSize).toBe(0);
  expect([...budget.retainedValues()]).toEqual([]);
});

it.each([undefined,"after-prefix"] as const)("keeps a module paused through cold recapture (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const original=createRealm({callbackScheduling,sink:{log,error:vi.fn()}});
  const execution=original.evaluate('console.log("prefix");export const value=42;',
    {sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  for(let cycle=0;cycle<2;cycle++) {
    const restored=createRealm({snapshot,sink:{log,error:vi.fn()},
    sourceResolver:id=>({id,source:'console.log("prefix");export const value=42;'})});
    try {await restored.pause();snapshot=JSON.parse(await dump(restored));}
    finally {await restored.close();}
  }
  const restored=createRealm({snapshot,sink:{log,error:vi.fn()},
    sourceResolver:id=>({id,source:'console.log("prefix");export const value=42;'})});
  try {
    expect(await restored.evaluate('import {value} from "entry";export {value};',
      {sourceType:"module",filename:"next"})).toMatchObject({ok:true,returnValue:{value:42}});
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
  } finally {await restored.close();}
});

it.each([false,true])("keeps an unrelated classic import outside the restored module's completion group (nested=%s)", async nested => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const events:string[]=[];
  const sink={log:(value:unknown)=>{events.push(String(value));if(value === "checkpoint") entered();},error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:nested && id === "detached"
    ? 'await new Promise(resolve=>{globalThis.open=resolve});void import("forever");'
    : 'await new Promise(()=>{});export const value=1;'});
  const original=createRealm({classicScripts:true,callbackScheduling:"after-prefix",sourceResolver,sink});
  expect(await original.evaluate('void import("detached");0;')).toMatchObject({ok:true});
  const execution=original.evaluate(`console.log("checkpoint");${nested?'open();':''}export const value=42;`,
    {sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const restored=createRealm({snapshot,sourceResolver,sink});
  const next=restored.evaluate('console.log("next");1;').catch(error=>error);
  onTestFinished(async () => {await restored.close();await next;});
  expect(await next).toMatchObject({ok:true,returnValue:1});
  expect(events).toEqual(["checkpoint","next"]);
});

it.each([undefined,"after-prefix"] as const)("restores completion waiting on an import after the entry frame finishes (%s)", async callbackScheduling => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const events:string[]=[];
  const sink={log:(value:unknown)=>{events.push(String(value));if(value === "checkpoint") entered();},error:vi.fn()};
  const sourceResolver=(id:string)=>({id,source:'console.log("checkpoint");console.log("dependency complete");export const value=1;'});
  const original=createRealm({callbackScheduling,sourceResolver,sink});
  const execution=original.evaluate('void import("dep");export const value=42;',
    {sourceType:"module",filename:"entry"}).catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  const graph=Object.values(snapshot.heap as SerializedSnapshot["heap"]).find(value=>value.kind === "source-module-graph")!;
  expect(graph.records.find(record=>record.id === "entry")!.completed).toBe(true);
  const restored=createRealm({snapshot,sourceResolver,sink});
  try {
    expect(await restored.evaluate('console.log("next");return 1;')).toMatchObject({ok:true,returnValue:1});
    expect(events).toEqual(["checkpoint","dependency complete","next"]);
  } finally {await restored.close();}
});
