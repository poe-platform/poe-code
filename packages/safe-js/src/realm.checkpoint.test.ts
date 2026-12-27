import {expect, it, vi} from "vitest";
import {createRealm} from "./realm.js";
import {dump} from "./dump.js";
import {activeCancellation} from "./interp/cancel.js";
import {runResources} from "./interp/resources.js";
import {Budget} from "./interp/budget.js";

it.each([false,true].flatMap(classicScripts => [undefined,"after-prefix"].map(callbackScheduling => ({
  classicScripts, callbackScheduling: callbackScheduling as "after-prefix"|undefined
}))))("restores a paused realm evaluation (classic=$classicScripts, scheduling=$callbackScheduling)", async options => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const log=vi.fn(entered);
  const original=createRealm({...options,sink:{log,error:vi.fn()}});
  expect(await original.evaluate("let prefix=0; let answer=0;")).toMatchObject({ok:true});
  const execution=original.evaluate(`prefix++; console.log("prefix");
    let subtotal=0; for(let i=0;i<100;i++)subtotal+=i; answer=subtotal+prefix;`);
  let snapshot;
  try {
    await ready;
    await original.pause();
    const captures=await Promise.all([dump(original),dump(original)]);
    expect(JSON.parse(captures[0])).toEqual(JSON.parse(captures[1]));
    snapshot=JSON.parse(captures[0]);
    expect(snapshot.execution).toBeDefined();
  } finally {
    original.resume();
    expect(await execution).toMatchObject({ok:true});
    await original.close();
  }
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sink:{log,error:vi.fn()}});
  try {
    await restored.pause();
    const cold=JSON.parse(await dump(restored));
    expect(cold.execution).toBeDefined();
    restored.resume();
    expect(await restored.evaluate(options.classicScripts ? "[prefix,answer]" : "return [prefix,answer]"))
      .toMatchObject({ok:true,returnValue:[1,4951]});
    expect(log).toHaveBeenCalledExactlyOnceWith("prefix");
  } finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it.each([undefined,"after-prefix"] as const)("closes a restored realm while its saved evaluation is suspended (%s)", async callbackScheduling => {
  let signal!:()=>void;
  let ready=new Promise<void>(resolve=>{signal=resolve});
  const original=createRealm({callbackScheduling,sink:{log:()=>signal(),error:vi.fn()}});
  const execution=original.evaluate('console.log("start"); console.log("resumed"); await new Promise(()=>{});');
  // Attach before closing so cancellation never leaves an unobserved evaluation.
  const completed=execution.catch(error=>error);
  let snapshot;
  try {
    await ready; await original.pause(); snapshot=JSON.parse(await dump(original));
  } finally {await original.close(); await completed;}
  ready=new Promise<void>(resolve=>{signal=resolve});
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sink:{log:()=>signal(),error:vi.fn()}});
  const next=restored.evaluate("return 1").catch(error=>error);
  await ready;
  await restored.close();
  const error=await next;
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({message: "SafeJS realm is closed."});
  expect(budget.currentDataSize).toBe(0);
});

it.each([false,true])("preserves restored evaluation failure handling (report=%s)", async report => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({classicScripts:true,classicScriptErrors:report?"report":"fatal",
    sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate('console.log("start"); throw new TypeError("after checkpoint");').catch(error=>error);
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {original.resume(); await execution; await original.close();}
  const budget=new Budget();
  const restored=createRealm({snapshot,budget});
  try {
    if(report) expect(await restored.evaluate("42")).toMatchObject({ok:true,returnValue:42});
    else await expect(restored.evaluate("42")).rejects.toThrow("after checkpoint");
  } finally {await restored.close();}
  expect(budget.currentDataSize).toBe(0);
});

it("revokes saved finally bodies when closing a cold paused realm", async () => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const events:unknown[]=[];
  const sink={log:(value:unknown)=>{events.push(value);entered();},error:vi.fn()};
  const original=createRealm({sink});
  const execution=original.evaluate('try{console.log("prefix");console.log("after");}finally{console.log("cleanup");}').catch(error=>error);
  let snapshot;
  try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
  finally {await original.close();await execution;}
  expect(events).toEqual(["prefix"]);
  events.length=0;
  const restored=createRealm({snapshot,sink});
  try {await restored.pause();await dump(restored);}
  finally {await restored.close();}
  expect(events).toEqual([]);
});

it.each([
  'Promise.resolve().then(()=>console.log("job"))',
  'Promise.resolve({then(){console.log("job")}})',
  'Promise.resolve({then:(()=>console.log("job")).bind(null)})',
  'Promise.resolve({then:new Proxy(()=>console.log("job"),{})})'
])(
  "revokes a restored queued callback on close (%s)", async job => {
    let entered!:()=>void;
    const ready=new Promise<void>(resolve=>{entered=resolve});
    const log=vi.fn(entered);
    const original=createRealm({sink:{log,error:vi.fn()}});
    const execution=original.evaluate(`${job};console.log("prefix");`).catch(error=>error);
    let snapshot;
    try {await ready;await original.pause();snapshot=JSON.parse(await dump(original));}
    finally {await original.close();await execution;}
    expect(log.mock.calls).toEqual([["prefix"]]);
    const restored=createRealm({snapshot,sink:{log,error:vi.fn()}});
    try {await restored.pause();await dump(restored);}
    finally {await restored.close();}
    expect(log.mock.calls).toEqual([["prefix"]]);
  }
);

it.each(["Promise.resolve().then(()=>{count++})", "Promise.resolve({then(resolve){count++; resolve()}})"])("retains detached queued promise jobs at a realm checkpoint (%s)", async job => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate(`let count=0; ${job};
    console.log("queued"); let sum=0; for(let i=0;i<100;i++)sum+=i;`);
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {original.resume(); await execution; await original.close();}
  const restored=createRealm({snapshot});
  try {expect(await restored.evaluate("return count")).toMatchObject({ok:true,returnValue:1});}
  finally {await restored.close();}
});

it("closes a saved evaluation activated without starting a new evaluation", async () => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({sink:{log:()=>entered(),error:vi.fn()}});
  const execution=original.evaluate('console.log("start"); console.log("resumed"); await new Promise(()=>{});').catch(error=>error);
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  ready=new Promise<void>(resolve=>{entered=resolve});
  const budget=new Budget();
  const restored=createRealm({snapshot,budget,sink:{log:()=>entered(),error:vi.fn()}});
  restored.sourceModuleStatus();
  await ready;
  await restored.close();
  expect(budget.currentDataSize).toBe(0);
});

it.each([undefined,"after-prefix"] as const)("checkpoints a restored realm evaluation again (%s)", async callbackScheduling => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const events:string[]=[];
  const sink={log:(value:unknown)=>{events.push(String(value));entered();},error:vi.fn()};
  let realm=createRealm({callbackScheduling,sink});
  let pending=realm.evaluate('let count=1; console.log("first"); count++; console.log("second"); count++; console.log("third");');
  for (let cycle=0;cycle<2;cycle++) {
    let snapshot;
    try {await ready; await realm.pause(); snapshot=JSON.parse(await dump(realm));}
    finally {await realm.close(); await pending.catch(()=>undefined);}
    ready=new Promise<void>(resolve=>{entered=resolve});
    realm=createRealm({snapshot,sink});
    pending=realm.evaluate("return count");
  }
  try {
    expect(await pending).toMatchObject({ok:true,returnValue:3});
    expect(events).toEqual(["first","second","third"]);
  } finally {await realm.close();}
});

it.each([undefined,"after-prefix"] as const)("restores the source loader for a paused classic script (%s)", async callbackScheduling => {
  const requested:Array<[string,string]>=[];
  const sourceResolver=(specifier:string,referrer:string)=>{
    requested.push([specifier,referrer]);
    return {id:new URL(specifier,referrer).href,source:"export const answer=42"};
  };
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({classicScripts:true,callbackScheduling,sourceResolver,sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate('var loaded; console.log("start"); loaded=import("./dep.js").then(m=>m.answer,e=>"import failed: "+e.message);',
    {filename:"https://example.test/scripts/entry.js"});
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {
    original.resume(); const result=await execution;
    if (!result.ok) throw new Error(result.error.message);
    expect(await result.returnValue).toBe(42); await original.close();
  }
  const restored=createRealm({snapshot,sourceResolver});
  try {
    const result=await restored.evaluate("loaded");
    if (!result.ok) throw new Error(result.error.message);
    expect(await result.returnValue).toBe(42);
    expect(requested).toEqual(Array(2).fill(["./dep.js","https://example.test/scripts/entry.js"]));
  } finally {await restored.close();}
});


it.each(["evaluate","status","dump"] as const)("keeps cancellation ownership when restoration starts through %s", async activate => {
  let entered!:()=>void;
  let ready=new Promise<void>(resolve=>{entered=resolve});
  const contexts:boolean[]=[];
  const sink={log:()=>{
    const signal=activeCancellation.getStore()?.signal;
    contexts.push(signal !== undefined && signal === runResources.getStore()?.signal);
    entered();
  },error:vi.fn()};
  const original=createRealm({sink});
  const execution=original.evaluate('console.log("start"); console.log("resumed");');
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {await original.close(); await execution.catch(()=>undefined);}
  ready=new Promise<void>(resolve=>{entered=resolve});
  const restored=createRealm({snapshot,sink});
  try {
    if(activate==="evaluate") await restored.evaluate("return 1");
    else if(activate==="status") restored.sourceModuleStatus();
    else {
      const completed=JSON.parse(await dump(restored));
      expect(completed.execution).toBeUndefined();
      const again=createRealm({snapshot:completed});
      try {again.sourceModuleStatus(); await dump(again);}
      finally {await again.close();}
    }
    await ready;
    expect(contexts).toEqual([true,true]);
  } finally {await restored.close();}
});

it.each(["throw", "rejection"])("preserves a saved evaluation failure when dumping a cold restored realm (%s)", async failure => {
  let entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve});
  const original=createRealm({sink:{log:entered,error:vi.fn()}});
  const execution=original.evaluate(`let answer=1;console.log("start");answer++;
    ${failure === "throw" ? 'throw new Error("saved failure")' : 'Promise.reject(new Error("saved failure")); for(let i=0;i<50;i++)answer+=i;'}`).catch(error=>error);
  let snapshot;
  try {await ready; await original.pause(); snapshot=JSON.parse(await dump(original));}
  finally {await original.close(); await execution;}
  const restored=createRealm({snapshot});
  let captured:unknown;
  try {captured=await dump(restored).catch(error=>error);}
  finally {await restored.close();}
  if(typeof captured!=="string") {
    expect(captured).toMatchObject({message: expect.stringContaining(failure === "throw" ? "saved failure" : "Unhandled guest promise rejection")});
    return;
  }
  const again=createRealm({snapshot:JSON.parse(captured)});
  try {await expect(again.evaluate("return answer")).rejects.toMatchObject({message:expect.stringContaining(failure === "throw" ? "saved failure" : "Unhandled guest promise rejection")});}
  finally {await again.close();}
});
