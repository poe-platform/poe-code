import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each(["fromCharCode","fromCodePoint"])("resumes String.%s through successive argument conversions",async method=>{
  const code=method==="fromCodePoint"?128512:55296;
  const source=`const log=[];return [String.${method}({valueOf(){log.push("first");mark(1);return 65}},
    {get [Symbol.toPrimitive](){log.push("get");mark(2);return hint=>{log.push(hint);mark(3);return ${code}}}}),log]`;
  const expected={ok:true,returnValue:[method==="fromCodePoint"?"A😀":"A\ud800",["first","get","number"]]};
  let snapshot;
  for(let stop=1;stop<=3;stop++) {
    const entered=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<stop)throw new Error("Repeated string code conversion");
      if(index===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated string code conversion");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(["fromCharCode","fromCodePoint"])("advances String.%s through small step slices",async method=>{
  const source=`let calls=0;await 0;return [String.${method}(65,{valueOf(){calls++;return 66}},67),calls];`;
  const expected={ok:true,returnValue:["ABC",1]};
  const initial=run(source);
  let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<45;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each([
  {method:"fromCharCode",input:"66",suffix:"B"},
  {method:"fromCharCode",input:"NaN",suffix:"\0"},
  {method:"fromCharCode",input:"Infinity",suffix:"\0"},
  {method:"fromCharCode",input:"-Infinity",suffix:"\0"},
  {method:"fromCodePoint",input:"66",suffix:"B"},
  {method:"fromCodePoint",input:"-0",suffix:"\0"},
  {method:"fromCodePoint",input:"128512",suffix:"😀"},
])("retains $method $input conversion when output admission fails",async ({method,input,suffix})=>{
  const source=`return String.${method}(...Array(64).fill(65),{valueOf(){mark();return ${input}}})`;
  const mark=vi.fn();
  const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:"A".repeat(64)+suffix});
  expect(mark).toHaveBeenCalledOnce();
  if(input==="66")for(const change of ["part","value","index","phase"]) {
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`String.${method}`);
    const state=heap[frame.state.id].entries;
    if(change==="part")state.part="changed";
    if(change==="value")state.value={kind:"number",value:"invalid"};
    if(change==="index")state.index=100;
    if(change==="phase")state.phase="convert";
    expect(()=>restore(invalid,{source,bindings:{mark}}),change).toThrow(SnapshotValidationError);
  }
});

it.each([
  {method:"fromCharCode",value:"return 65.5",expected:"AAZ",last:true},
  {method:"fromCodePoint",value:"return 65.5",expected:"RangeError",last:false},
  {method:"fromCodePoint",value:"return NaN",expected:"RangeError",last:false},
  {method:"fromCharCode",value:"return 1n",expected:"TypeError",last:false},
  {method:"fromCodePoint",value:"return Symbol()",expected:"TypeError",last:false},
  {method:"fromCharCode",value:"throw failure",expected:true,last:false},
  {method:"fromCodePoint",value:"return String.fromCodePoint({valueOf(){return 66}}).charCodeAt(0)",expected:"ABZ",last:true},
])("preserves $method completion for $value",async({method,value,expected,last})=>{
  const source=`const log=[],failure={};let result;try{result=String.${method}(
    {valueOf(){log.push("first");return 65}},{valueOf(){log.push("second");mark();${value}}},
    {valueOf(){log.push("last");return 90}})}catch(e){result=e===failure?true:e.name}return [result,log]`;
  const result={ok:true,returnValue:[expected,["first","second",...(last?["last"]:[])]]};
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(result);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}})).toMatchObject(result);
});

it.each(["fromCharCode","fromCodePoint"])("restores aliased %s in a persistent realm",async method=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});
  let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.${method};String.${method}=()=>"changed";
      globalThis.result=original(65,{valueOf(){calls++;for(let i=0;i<30;i++){}return 66}});`)).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,String.${method}()];`)).toMatchObject({ok:true,returnValue:[1,"AB","changed"]});}
    finally{await restored.close();}
  }
});
