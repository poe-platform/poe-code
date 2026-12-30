import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each([
  {method:"repeat",expected:"A😀BA😀B"},{method:"at",expected:"\ude00"},{method:"charAt",expected:"\ude00"},
  {method:"charCodeAt",expected:56832},{method:"codePointAt",expected:56832},
])("resumes String.$method receiver and argument conversions",async({method,expected})=>{
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "A😀B"}},
    {get [Symbol.toPrimitive](){log.push("get");mark(2);return hint=>{log.push(hint);mark(3);return 2}}}),log]`;
  let snapshot;const result={ok:true,returnValue:[expected,["receiver","get","number"]]};
  for(let stop=1;stop<=3;stop++){
    const entered=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated string conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(result);}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}})).toMatchObject(result);
});

it.each(["repeat","at","charAt","charCodeAt","codePointAt"])("advances String.%s in small step slices",async method=>{
  const source=`let calls=0;await 0;return ["abc".${method}({valueOf(){calls++;return 1}}),calls]`;
  const expected={ok:true,returnValue:[method==="repeat"?"abc":method==="at"||method==="charAt"?"b":98,1]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<45;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("resumes repeat output admission without replaying its argument conversion",async()=>{
  const source=`return "ab".repeat({valueOf(){mark();return 40}})`;const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"ab".repeat(40)});
  expect(mark).toHaveBeenCalledOnce();
  for(const key of ["result","number","text","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.repeat");
    const state=heap[frame.state.id].entries;
    if(key==="result")state.result="wrong";
    if(key==="number")state.number={kind:"number",value:"Infinity"};
    if(key==="text")state.text="other";
    if(key==="phase")state.phase="number";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});

it("retains a converted string receiver at primitive string admission",async()=>{
  const source=`return String.prototype.at.call({toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}},-1)`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"9"});expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {method:"repeat",number:"NaN",expected:""},{method:"repeat",number:"-0",expected:""},
  {method:"repeat",number:"-0.5",expected:""},{method:"repeat",number:"Infinity",expected:"RangeError"},
  {method:"repeat",number:"-1",expected:"RangeError"},{method:"repeat",number:"1n",expected:"TypeError"},
  {method:"at",number:"-1",expected:"B"},{method:"at",number:"Infinity",expected:undefined},
  {method:"charAt",number:"-1",expected:""},{method:"charAt",number:"NaN",expected:"A"},
  {method:"charCodeAt",number:"Infinity",expected:NaN},{method:"charCodeAt",number:"Symbol()",expected:"TypeError"},
  {method:"codePointAt",number:"1.9",expected:128512},{method:"codePointAt",number:"-Infinity",expected:undefined},
])("preserves String.$method($number) across restore",async({method,number,expected})=>{
  const source=`try{return "A😀B".${method}({valueOf(){mark();return ${number}}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("resumes a child repeat admission inside a Temporal option getter",async()=>{
  const source=`return Temporal.PlainDate.from({year:2024,month:1,day:2},{get overflow(){mark();"x".repeat(80);return "reject"}}).day`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:2});expect(mark).toHaveBeenCalledOnce();
});

it.each(["at","repeat"])("restores an aliased String.%s in a persistent realm",async method=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.${method};String.prototype.${method}=()=>"changed";
      globalThis.result=original.call("ab",{valueOf(){calls++;for(let i=0;i<30;i++){}return 1}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"ab".${method}()];`)).toMatchObject({ok:true,returnValue:[1,method==="at"?"b":"ab","changed"]});}
    finally{await restored.close();}
  }
});
