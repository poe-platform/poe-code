import {expect,it,vi} from "vitest";
import {callStringMethod} from "./interp/methods/string.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";

it.each(["padStart","padEnd"])("resumes String.%s receiver, length and filler conversions",async method=>{
  const source=`const log=[];return [String.prototype.${method}.call({toString(){log.push("receiver");mark(1);return "ab"}},
    {valueOf(){log.push("length");mark(2);return 5}},
    {get [Symbol.toPrimitive](){log.push("get");mark(3);return hint=>{log.push(hint);mark(4);return "xy"}}}),log]`;
  const expected={ok:true,returnValue:[method==="padStart"?"xyxab":"abxyx",["receiver","length","get","string"]]};let snapshot;
  for(let stop=1;stop<=4;stop++){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated padding conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["padStart","padEnd"])("advances String.%s through small step slices",async method=>{
  const source=`let calls=0;await 0;return ["ab".${method}({valueOf(){calls++;return 5}},{toString(){calls++;return "xy"}}),calls]`;
  const expected={ok:true,returnValue:[method==="padStart"?"xyxab":"abxyx",2]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each(["receiver","filler","result"])("retains padding %s at string admission",async kind=>{
  const value=`{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}`;
  const source=kind==="receiver"?`return String.prototype.padStart.call(${value},1)`:
    kind==="filler"?`return "a".padEnd(2,${value})`:`return "a".padEnd(70,{toString(){mark();return "x"}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:kind==="receiver"?
    "123456789012345678901234567890123456789012345678901234567890123456789":kind==="filler"?"a1":"a"+"x".repeat(69)});
  expect(mark).toHaveBeenCalledOnce();
  if(kind==="result")for(const key of ["length","filler","result","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.padEnd");
    const state=heap[frame.state.id].entries;
    if(key==="length")state.length=-1;
    if(key==="filler")state.filler="y";
    if(key==="result")state.result="wrong";
    if(key==="phase")state.phase="filler";
    expect(()=>restore(invalid,{source,bindings:{mark}}),key).toThrow(SnapshotValidationError);
  }
});


it.each([
  {length:"1",filler:"Symbol()",expected:"ab"},
  {length:"NaN",filler:"Symbol()",expected:"ab"},
  {length:"-Infinity",filler:"Symbol()",expected:"ab"},
  {length:"Infinity",filler:'""',expected:"ab"},
  {length:"5.9",filler:"undefined",expected:"abund"},
  {length:"5",filler:"null",expected:"abnul"},
  {length:"5",filler:"12n",expected:"ab121"},
  {length:"5",filler:"Symbol()",expected:"TypeError"},
  {length:"Infinity",filler:'"x"',expected:"RangeError"},
  {length:"1n",filler:'"x"',expected:"TypeError"},
])("restores padding length $length and filler $filler",async({length,filler,expected})=>{
  const source=`const log=[];let result;try{result="ab".padEnd({valueOf(){log.push("length");mark();return ${length}}},
    {toString(){log.push("filler");return ${filler}}})}catch(e){result=e.name}return [result,log]`;
  const skipped=["1","NaN","-Infinity","1n"].includes(length);
  const result={ok:true,returnValue:[expected,skipped?["length"]:["length","filler"]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(result);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated length")},"re-issue")}})).toMatchObject(result);
});

it.each(["padStart","padEnd"] as const)("preserves direct primitive %s behavior",method=>{
  expect(callStringMethod("ab",method,[4],new Budget())).toBe(method==="padStart"?"  ab":"ab  ");
  expect(callStringMethod("ab",method,[4,undefined],new Budget())).toBe(method==="padStart"?"  ab":"ab  ");
  expect(callStringMethod("ab",method,[1,Symbol()],new Budget())).toBe("ab");
  expect(()=>callStringMethod("ab",method,[Symbol()],new Budget())).toThrow(TypeError);
  expect(()=>callStringMethod("ab",method,[Infinity,"x"],new Budget())).toThrow(RangeError);
});

it("restores nested padding calls",async()=>{
  const source=`return "a".padStart(3,{toString(){return "x".padEnd(2,{toString(){mark();return "y"}})}})`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"xya"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated padding hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:"xya"});
});

it("restores an aliased padding method in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.prototype.padStart;String.prototype.padStart=()=>"changed";
      globalThis.result=original.call("a",4,{toString(){calls++;for(let i=0;i<30;i++){}return "x"}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,"a".padStart()];`)).toMatchObject({ok:true,returnValue:[1,"xxxa","changed"]});}
    finally{await restored.close();}
  }
});
