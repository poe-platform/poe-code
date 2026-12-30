import {expect,it,vi} from "vitest";
import {callStringMethod} from "./interp/methods/string.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each([
  {method:"toLowerCase",expected:" ab "},{method:"toUpperCase",expected:" AB "},
  {method:"trim",expected:"Ab"},{method:"trimStart",expected:"Ab "},{method:"trimEnd",expected:" Ab"},
])("resumes String.$method receiver conversion",async({method,expected})=>{
  const source=`const log=[];return [String.prototype.${method}.call({get [Symbol.toPrimitive](){log.push("get");mark(1);
    return hint=>{log.push(hint);mark(2);return " Ab "}}}),log]`;
  const result={ok:true,returnValue:[expected,["get","string"]]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated string conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(result);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(result);
});

it.each([{method:"toLowerCase",input:"İ",output:"i\u0307"},{method:"toUpperCase",input:"ß",output:"SS"}])(
  "retains completed $method when expanded output exceeds string budget",async({method,input,output})=>{
  const source=`return String.prototype.${method}.call({toString(){mark();return "${input}".repeat(40)}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:output.repeat(40)});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["result","text","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`String.${method}`);
    const state=heap[frame.state.id].entries;
    if(key==="result")state.result="wrong";
    if(key==="text")state.text="other";
    if(key==="phase")state.phase="apply";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});

it("retains a transformed receiver primitive at string admission",async()=>{
  const source=`return String.prototype.trim.call({toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"123456789012345678901234567890123456789012345678901234567890123456789"});
  expect(mark).toHaveBeenCalledOnce();
});


it.each(["trim","toUpperCase"])("advances %s through small step slices",async method=>{
  const source=`let calls=0;await 0;return [String.prototype.${method}.call({toString(){calls++;return " a "}}),calls]`;
  const expected={ok:true,returnValue:[method==="trim"?"a":" A ",1]};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("preserves direct synchronous string transformations",()=>{
  expect(callStringMethod("  x  ","trim",[],new Budget({stringLength:1}))).toBe("x");
  expect(callStringMethod("  x","trimStart",[],new Budget({stringLength:1}))).toBe("x");
  expect(callStringMethod("x  ","trimEnd",[],new Budget({stringLength:1}))).toBe("x");
  expect(callStringMethod("AB","toLowerCase",[],new Budget())).toBe("ab");
  expect(callStringMethod("ß","toUpperCase",[],new Budget())).toBe("SS");
  expect(()=>callStringMethod("ß","toUpperCase",[],new Budget({stringLength:1}))).toThrow();
  expect(()=>callStringMethod(Symbol(),"trim",[],new Budget())).toThrow(TypeError);
});

it("restores nested case transformations",async()=>{
  const source=`return String.prototype.toLowerCase.call({toString(){return String.prototype.toUpperCase.call({toString(){mark();return "ab"}})}})`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"ab"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:"ab"});
});

it("preserves a throwing converted primitive across restore",async()=>{
  const source=`try{return String.prototype.trim.call({toString(){mark();return Symbol()}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"TypeError"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:"TypeError"});
});

it.each(["trimLeft","trimRight"])("restores the %s alias in a persistent realm",async alias=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.${alias};String.prototype.${alias}=()=>"changed";
      globalThis.result=original.call({toString(){calls++;for(let i=0;i<30;i++){}return " a "}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result," a ".${alias}()];`)).toMatchObject({ok:true,returnValue:[1,alias==="trimLeft"?"a ":" a","changed"]});}
    finally{await restored.close();}
  }
});
