import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["add","subtract"])("retains %s duration getters and conversions across checkpoints",async method=>{
  const source=`const log=[],value=new Temporal.Instant(2000000000n).${method}({
    get milliseconds(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 250}}},
    get seconds(){log.push(3);mark(3);return {valueOf(){log.push(4);mark(4);return 1}}}});
    return [value.epochNanoseconds,log]`;
  const expected={ok:true,returnValue:[method==="add"?3250000000n:750000000n,[1,2,3,4]]};let snapshot;
  for(const stop of [1,2,3,4]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated duration field");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before duration field")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated duration hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["add","subtract"].flatMap(method=>["string","object"].map(kind=>({method,kind}))))(
  "advances $method $kind durations through tiny slices",async({method,kind})=>{
  const source=`const receiver=new Temporal.Instant(2000000000n);let calls=0;await 0;const value=receiver.${method}(
    ${kind==="string"?'"PT1.25S"':'{get milliseconds(){calls++;return 250},seconds:{valueOf(){calls++;return 1}}}'});
    return [value.epochNanoseconds,calls,Object.getPrototypeOf(value)===Temporal.Instant.prototype]`;
  const expected={ok:true,returnValue:[method==="add"?3250000000n:750000000n,kind==="string"?0:2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["add","subtract"].flatMap(method=>["abrupt","nonfinite","calendar","mixed","range","negative"].map(variant=>({method,variant}))))(
  "preserves $method $variant duration completion across restore",async({method,variant})=>{
  const receiver=variant==="range"?(method==="add"?'8640000000000000000000n':'-8640000000000000000000n'):'0n';
  const source=`const reason={};let calls=0,result;try{result=new Temporal.Instant(${receiver}).${method}({
    ${variant==="calendar"?'days:1,':variant==="mixed"?'hours:1,':''}get seconds(){calls++;mark();
      ${variant==="abrupt"?'throw reason':`return ${variant==="nonfinite"?'Infinity':["mixed","negative"].includes(variant)?'-1':'1'}`}}}).epochNanoseconds}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="negative"?(method==="add"?-1000000000n:1000000000n):"RangeError",1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before duration hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated duration hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["add","subtract"])("retains branded %s duration values through tiny slices",async method=>{
  const source=`const receiver=new Temporal.Instant(0n),input=new Temporal.Duration(0,0,0,0,0,0,1);
    Object.defineProperty(input,"seconds",{get(){throw new Error("Unexpected field getter")}});await 0;
    return receiver.${method}(input).epochNanoseconds`;
  const expected={ok:true,returnValue:method==="add"?1000000000n:-1000000000n};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["add","subtract"])("retains nested %s duration readers across recovery",async method=>{
  const source=`let calls=0;const value=new Temporal.Instant(0n).${method}({get seconds(){calls++;
    return Number(new Temporal.Instant(0n).add({get seconds(){calls++;mark();return 1}}).epochNanoseconds)/1000000000}});
    return [value.epochNanoseconds,calls]`;
  const expected={ok:true,returnValue:[method==="add"?1000000000n:-1000000000n,2]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested reader")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested reader")},"re-issue")}}))
    .toMatchObject(expected);
});
