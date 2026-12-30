import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each(["slice","substring","substr"])("resumes String.%s receiver and both numeric arguments",async method=>{
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "abcdef"}},
    {valueOf(){log.push("start");mark(2);return 1}},
    {get [Symbol.toPrimitive](){log.push("get");mark(3);return hint=>{log.push(hint);mark(4);return 3}}}),log]`;
  const expected={ok:true,returnValue:[method==="substr"?"bcd":"bc",["receiver","start","get","number"]]};let snapshot;
  for(let stop=1;stop<=4;stop++){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated range conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));
      if(stop===3)for(const key of ["start","text","phase"]){
        const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
        const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`String.${method}`);
        const state=heap[frame.state.id].entries;
        if(key==="start")state.start={kind:"number",value:"invalid"};
        if(key==="text")state.text=17;
        if(key==="phase")state.phase="apply";
        expect(()=>restore(invalid,{source,bindings:{mark(){}}}),key).toThrow(SnapshotValidationError);
      }
    }
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["slice","substring","substr"])("advances String.%s through small budget slices",async method=>{
  const source=`let calls=0;await 0;return ["abc".${method}({valueOf(){calls++;return 1}},{valueOf(){calls++;return 2}}),calls]`;
  const expected={ok:true,returnValue:[method==="substr"?"bc":"b",2]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it("retains a range receiver primitive when string admission fails",async()=>{
  const source=`return String.prototype.slice.call({toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}},-1)`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"9"});expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {method:"slice",start:"-Infinity",end:"Infinity",expected:"abcdef"},
  {method:"slice",start:"NaN",end:"-1",expected:"abcde"},
  {method:"slice",start:"-0",end:"3.9",expected:"abc"},
  {method:"slice",start:"Infinity",end:"undefined",expected:""},
  {method:"substring",start:"4.8",end:"1.9",expected:"bcd"},
  {method:"substring",start:"-Infinity",end:"NaN",expected:""},
  {method:"substring",start:"1",end:"undefined",expected:"a"},
  {method:"substr",start:"-2",end:"Infinity",expected:"ef"},
  {method:"substr",start:"-Infinity",end:"2",expected:"ab"},
  {method:"substr",start:"1",end:"-1",expected:""},
  {method:"substr",start:"1",end:"undefined",expected:""},
  {method:"slice",start:"1",end:"1n",expected:"TypeError"},
])("restores String.$method with $start/$end",async({method,start,end,expected})=>{
  const source=`try{return "abcdef".${method}(${start},{valueOf(){mark();return ${end}}})}catch(e){return e.name}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated range hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it.each(["slice","substring","substr"])("preserves omitted end and throwing start for %s",async method=>{
  const source=`const log=[],failure={};let thrown;try{String.prototype.${method}.call({toString(){log.push("receiver");return "abc"}},
    {valueOf(){mark();log.push("start");throw failure}},{valueOf(){log.push("end");return 1}})}catch(e){thrown=e===failure}
    return [thrown,log,"abc".${method}(1),"abc".${method}(1,undefined)]`;
  const expected={ok:true,returnValue:[true,["receiver","start"],"bc","bc"]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject(expected);
});

it("restores an aliased range method in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.slice;String.prototype.slice=()=>"changed";
      globalThis.result=original.call("abc",{valueOf(){calls++;for(let i=0;i<30;i++){}return 1}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"abc".slice()];`)).toMatchObject({ok:true,returnValue:[1,"bc","changed"]});}
    finally{await restored.close();}
  }
});
