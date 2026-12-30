import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["compare","equals"])("retains %s input conversion order across repeated checkpoints",async method=>{
  const value=(offset:number,text:string)=>`{get [Symbol.toPrimitive](){log.push(${offset});mark(${offset});return function(hint){
    log.push(${offset+1});mark(${offset+1});if(hint!=="string")throw new Error("Wrong hint");return "${text}"}}}`;
  const expression=method==="compare"?`Temporal.Instant.compare(${value(1,"1970-01-01T00:00:00Z")},${value(3,"1970-01-01T00:00:01Z")})`
    :`new Temporal.Instant(0n).equals(${value(1,"1970-01-01T00:00:00Z")})`;
  const source=`const log=[];const result=${expression};return [result,log]`;
  const stops=method==="compare"?[1,2,3,4]:[1,2],expected={ok:true,returnValue:[method==="compare"?-1:true,stops]};let snapshot;
  for(const stop of stops){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated Instant input conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["compare","equals"])("advances %s parsing through small step budgets",async method=>{
  const input=`{toString(){calls++;return "1970-01-01T00:00:00Z"}}`;
  const source=`const receiver=new Temporal.Instant(0n);let calls=0;await 0;
    const result=${method==="compare"?`Temporal.Instant.compare(${input},${input})`:`receiver.equals(${input})`};return [result,calls]`;
  const expected={ok:true,returnValue:[method==="compare"?0:true,method==="compare"?2:1]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["compare","equals"].flatMap(method=>["range","type","abrupt","fallback"].map(variant=>({method,variant}))))(
  "preserves $method $variant behavior across restore",async({method,variant})=>{
  const input=variant==="fallback"?`{toString(){log.push("string");return {}},valueOf(){log.push("value");mark();return "1970-01-01T00:00:00Z"}}`
    :`{[Symbol.toPrimitive](){log.push("primitive");mark();${variant==="abrupt"?'throw reason':`return ${variant==="range"?'"invalid instant"':'12'}`}}}`;
  const source=`const reason={},log=[];let result;try{result=${method==="compare"?`Temporal.Instant.compare(${input},{toString(){log.push("second");return "1970-01-01T00:00:00Z"}})`:`new Temporal.Instant(0n).equals(${input})`}}
    catch(error){result=error===reason?"same":error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="range"?"RangeError":variant==="type"?"TypeError":method==="compare"?0:true,
    variant==="fallback"?["string","value",...(method==="compare"?["second"]:[])]:["primitive"]]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before input hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["compare","equals"])("retains branded %s inputs through tiny slices without calling coercion hooks",async method=>{
  const source=`const first=new Temporal.Instant(0n),second=new Temporal.ZonedDateTime(0n,"UTC");
    first[Symbol.toPrimitive]=second[Symbol.toPrimitive]=()=>{throw new Error("Unexpected coercion")};await 0;
    return ${method==="compare"?'Temporal.Instant.compare(first,second)':'first.equals(second)'}`;
  const expected={ok:true,returnValue:method==="compare"?0:true};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
