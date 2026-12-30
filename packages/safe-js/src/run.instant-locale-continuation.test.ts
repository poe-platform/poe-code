import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("resumes Instant locale and option hooks in order",async()=>{
  const source=`const log=[];return [new Temporal.Instant(-1n).toLocaleString(
    {get length(){log.push("length");mark(1);return 1},get 0(){log.push("item");mark(2);return {toString(){log.push("locale");mark(3);return "en"}}}},
    {get timeZone(){log.push("zone");mark(4);return {toString(){log.push("zone-string");mark(5);return "UTC"}}},fractionalSecondDigits:3}),log]`;
  const expected={ok:true,returnValue:["999",["length","item","locale","zone","zone-string"]]};let snapshot;
  expect(await run(source,{bindings:{mark:()=>{}}})).toMatchObject(expected);
  for(const stop of [1,2,3,4,5]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated Instant locale hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject(expected);
});

it("advances Instant locale formatting through small step slices",async()=>{
  const source=`await 0;return new Temporal.Instant(-1n).toLocaleString("en",{timeZone:"UTC",fractionalSecondDigits:3})`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject({ok:true,returnValue:"999"});
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:"999"});
});

it("retains Instant output after string admission fails",async()=>{
  const source=`return new Temporal.Instant(0n).toLocaleString("en",{dateStyle:"full",timeStyle:"full",get timeZone(){mark();return "America/Los_Angeles"}})`;
  const expected=await run(source,{bindings:{mark:()=>{}}});expect(expected.ok).toBe(true);
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:48})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:expected.returnValue});
  expect(mark).toHaveBeenCalledOnce();
  const frame=Object.values(snapshot.heap as Record<string,any>).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.Instant.toLocaleString") as any;
  const state=snapshot.heap[frame.state.id].entries;state.time={kind:"number",value:"NaN"};state.result="Invalid Date";
  await expect(run(source,{snapshot,bindings:{mark}})).rejects.toMatchObject({name:"SnapshotValidationError"});
});

it.each([
  `method.bind(instant)("en",options)`,
  `Reflect.apply(method,instant,["en",options])`,
  `new Proxy(method,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}}).call(instant,"en",options)`
])("resumes an indirect Instant locale call: %s",async expression=>{
  const source=`const instant=new Temporal.Instant(-1n);const method=instant.toLocaleString;
    const options={get timeZone(){mark();return "UTC"},fractionalSecondDigits:3};return ${expression}`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:"999"});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject({ok:true,returnValue:"999"});
});

it("preserves an abrupt option conversion across a checkpoint",async()=>{
  const source=`const reason={};try{new Temporal.Instant(0n).toLocaleString("en",{
    get timeZone(){mark();throw reason},get year(){throw new Error("Unexpected option read")}
  })}catch(error){return error===reason}`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}})).toMatchObject({ok:true,returnValue:true});
});

it.each(["locale","option"])("retains the Instant %s primitive before string admission",async position=>{
  const hook=`{toString(){mark();return 10n**90n}}`;
  const source=`try{return new Temporal.Instant(0n).toLocaleString(${position==="locale"?`[${hook}]`:"'en'"},
    {timeZone:${position==="option"?hook:"'UTC'"}})}catch(error){return error.name}`;
  expect(await run(source,{bindings:{mark:()=>{}}})).toMatchObject({ok:true,returnValue:"RangeError"});
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"RangeError"});
  expect(mark).toHaveBeenCalledOnce();
});
