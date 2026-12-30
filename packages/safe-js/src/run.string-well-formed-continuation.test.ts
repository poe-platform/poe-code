import {expect,it,vi} from "vitest";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each(["isWellFormed","toWellFormed"])("resumes String.%s receiver conversion",async method=>{
  const source=`const log=[];return [String.prototype.${method}.call({get [Symbol.toPrimitive](){log.push("get");mark(1);
    return hint=>{log.push(hint);mark(2);return "a\\ud800b"}}}),log]`;
  const expected={ok:true,returnValue:[method==="isWellFormed"?false:"a\ufffdb",["get","string"]]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated receiver conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["isWellFormed","toWellFormed"])("advances String.%s through small step slices",async method=>{
  const source=`let calls=0;await 0;return [String.prototype.${method}.call({toString(){calls++;return "a\\ud800b"}}),calls]`;
  const expected={ok:true,returnValue:[method==="isWellFormed"?false:"a\ufffdb",1]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each(["isWellFormed","toWellFormed"])("retains %s receiver primitive at string admission",async method=>{
  const source=`return String.prototype.${method}.call({toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:method==="isWellFormed"?true:
    "123456789012345678901234567890123456789012345678901234567890123456789"});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["value","phase","conversion"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`String.${method}`);
    const state=heap[frame.state.id].entries;
    if(key==="value")state.value=frame.state;
    if(key==="phase")state.phase="apply";
    if(key==="conversion")state.conversion=frame.state;
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});


it("restores nested well-formed string calls",async()=>{
  const source=`return String.prototype.isWellFormed.call({toString(){return String.prototype.toWellFormed.call({toString(){mark();return "a\\ud800b"}})}})`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:true});
});

it("preserves a non-stringable primitive across restore",async()=>{
  const source=`try{return String.prototype.toWellFormed.call({toString(){mark();return Symbol()}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"TypeError"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:"TypeError"});
});

it.each(["isWellFormed","toWellFormed"])("restores an aliased %s in a persistent realm",async method=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.${method};String.prototype.${method}=()=>"changed";
      globalThis.result=original.call({toString(){calls++;for(let i=0;i<30;i++){}return "a\\ud800b"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"a".${method}()];`)).toMatchObject({ok:true,returnValue:[1,method==="isWellFormed"?false:"a\ufffdb","changed"]});}
    finally{await restored.close();}
  }
});
