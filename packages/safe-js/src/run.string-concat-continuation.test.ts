import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it("resumes concat through receiver and successive argument hooks",async()=>{
  const source=`const log=[];return [String.prototype.concat.call({toString(){log.push("receiver");mark(1);return "A"}},
    {toString(){log.push("first");mark(2);return "B"}},
    {get [Symbol.toPrimitive](){log.push("get");mark(3);return hint=>{log.push(hint);mark(4);return "C"}}}),log]`;
  const expected={ok:true,returnValue:["ABC",["receiver","first","get","string"]]};let snapshot;
  for(let stop=1;stop<=4;stop++){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated concat conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances concat through small budget slices",async()=>{
  const source=`let calls=0;await 0;return ["a".concat({toString(){calls++;return "b"}},{toString(){calls++;return "c"}}),calls]`;
  const expected={ok:true,returnValue:["abc",2]};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("retains concat arguments after output admission failure",async()=>{
  const source=`return "a".repeat(64).concat({toString(){mark();return "B"}})`;const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"a".repeat(64)+"B"});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["part","index","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.concat");
    const state=heap[frame.state.id].entries;
    if(key==="part")state.part=42;
    if(key==="index")state.index=0;
    if(key==="phase")state.phase="primitive";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});

it.each(["receiver","argument"])("retains concat %s primitive after string admission failure",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="receiver"?`return String.prototype.concat.call(${value},"!")`:`return "!".concat(${value})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  const digits="123456789012345678901234567890123456789012345678901234567890123456789";
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==="receiver"?digits+"!":"!"+digits});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {body:`return String.prototype.concat.call({toString(){mark();return "r"}})`,expected:"r"},
  {body:`return "r".concat({toString(){mark();return "a"}},undefined,null,true,-0,2n)`,expected:"raundefinednulltrue02"},
  {body:`return "r".concat({toString(){mark();return Symbol()}},{toString(){throw "later"}})`,expected:"TypeError"},
  {body:`return "r".concat({toString(){mark();throw failure}},{toString(){throw "later"}})`,expected:true},
  {body:`return String.prototype.concat.call({toString(){mark();return Symbol()}},{toString(){throw "later"}})`,expected:"TypeError"},
  {body:`return "r".concat({toString(){mark();return "a".concat({toString(){return "b"}})}})`,expected:"rab"},
])("preserves concat completion for $body",async({body,expected})=>{
  const source=`const failure={};try{${body}}catch(e){return e===failure?true:e.name??e}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated concat hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("restores an aliased concat in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.concat;String.prototype.concat=()=>"changed";
      globalThis.result=original.call("a",{toString(){calls++;for(let i=0;i<30;i++){}return "b"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"a".concat()];`)).toMatchObject({ok:true,returnValue:[1,"ab","changed"]});}
    finally{await restored.close();}
  }
});
