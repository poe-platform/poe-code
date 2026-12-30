import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["add","subtract"])("retains %s duration getters and conversions across checkpoints",async method=>{
  const source=`const log=[],value=new Temporal.PlainTime(0,0,2).${method}({
    get milliseconds(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 250}}},
    get seconds(){log.push(3);mark(3);return {valueOf(){log.push(4);mark(4);return 1}}}});
    return [value.second*1000+value.millisecond,log]`;
  const expected={ok:true,returnValue:[method==="add"?3250:750,[1,2,3,4]]};let snapshot;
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
  const source=`const receiver=new Temporal.PlainTime(0,0,2);let calls=0;await 0;const value=receiver.${method}(
    ${kind==="string"?'"PT1.25S"':'{get milliseconds(){calls++;return 250},seconds:{valueOf(){calls++;return 1}}}'});
    return [value.second*1000+value.millisecond,calls,Object.getPrototypeOf(value)===Temporal.PlainTime.prototype]`;
  const expected={ok:true,returnValue:[method==="add"?3250:750,kind==="string"?0:2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});


it.each(["add","subtract"].flatMap(method=>["abrupt","nonfinite","calendar","mixed","fractional","negative","daywrap"].map(variant=>({method,variant}))))(
  "preserves $method $variant duration behavior across recovery",async({method,variant})=>{
  const source=`const reason={};let calls=0,result;try{result=new Temporal.PlainTime(0).${method}({
    ${variant==="calendar"?'years:1,months:1,weeks:1,days:1,':variant==="mixed"?'hours:1,':''}get seconds(){calls++;mark();
      ${variant==="abrupt"?'throw reason':`return ${variant==="nonfinite"?'Infinity':variant==="fractional"?'1.5':["mixed","negative"].includes(variant)?'-1':variant==="daywrap"?'86401':'1'}`}}}).toString()}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const positive=(method==="add")!==(variant==="negative");
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":["nonfinite","mixed","fractional"].includes(variant)?"RangeError":positive?"00:00:01":"23:59:59",1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before duration hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated duration hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["add","subtract"])("retains branded %s durations through one-step slices",async method=>{
  const source=`const receiver=new Temporal.PlainTime(0),input=new Temporal.Duration(0,0,0,0,0,0,1);
    Object.defineProperty(input,"seconds",{get(){throw new Error("Unexpected field getter")}});await 0;
    return receiver.${method}(input).toString()`;
  const expected={ok:true,returnValue:method==="add"?"00:00:01":"23:59:59"};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["add","subtract"])("retains nested %s duration readers",async method=>{
  const source=`let calls=0;const value=new Temporal.PlainTime(0).${method}({get seconds(){calls++;
    return new Temporal.PlainTime(0).add({get seconds(){calls++;mark();return 1}}).second}});
    return [value.toString(),calls]`;
  const expected={ok:true,returnValue:[method==="add"?"00:00:01":"23:59:59",2]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested reader")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested reader")},"re-issue")}}))
    .toMatchObject(expected);
});

it("validates saved PlainTime arithmetic progress",async()=>{
  const source=`return new Temporal.PlainTime(0).add({hours:1,seconds:{valueOf(){mark();return 1}}}).hour`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before duration conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:1});}
  for(const change of ["phase","input phase","index","field","result","lookup"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainTime.add")!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="install";
    if(change==="input phase")input.phase="skip-conversion";
    if(change==="index")input.index=11;
    if(change==="field")heap[input.fields.id].entries.hours=1.5;
    if(change==="result")state.result="already-added";
    if(change==="lookup")state.lookup=input.fields;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
