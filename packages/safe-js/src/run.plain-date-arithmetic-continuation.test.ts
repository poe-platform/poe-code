import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["add","subtract"])("retains %s duration getters and conversions across checkpoints",async method=>{
  const source=`const log=[],value=new Temporal.PlainDate(2026,1,15).${method}({
    get days(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 1}}}},
    {get overflow(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "constrain"}}}});
    return [value.day,log]`;
  const expected={ok:true,returnValue:[method==="add"?16:14,[1,2,3,4]]};let snapshot;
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
  const source=`const receiver=new Temporal.PlainDate(2026,1,15);let calls=0;await 0;const value=receiver.${method}(
    ${kind==="string"?'"P1D"':'{get days(){calls++;return {valueOf(){calls++;return 1}}}}'});
    return [value.day,calls,Object.getPrototypeOf(value)===Temporal.PlainDate.prototype]`;
  const expected={ok:true,returnValue:[method==="add"?16:14,kind==="string"?0:2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["add","subtract"].flatMap(method=>["constrain","reject","abrupt","invalid","time","negative"].map(variant=>({method,variant}))))(
  "retains $method $variant duration and overflow behavior",async({method,variant})=>{
  const source=`let calls=0,result;const reason={};try{const value=new Temporal.PlainDate(2026,${method==="add"?1:3},31,"gregory").${method}(
    ${variant==="time"?'{hours:47}':variant==="negative"?'{hours:-47}':'{months:1}'},
    {get overflow(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${JSON.stringify(variant==="reject"?'reject':variant==="invalid"?'nonsense':'constrain')}`}}});
    result=[value.month,value.day,value.calendarId]}catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":["reject","invalid"].includes(variant)?"RangeError":
    variant==="time"?(method==="add"?[2,1,"gregory"]:[3,30,"gregory"]):variant==="negative"?(method==="add"?[1,30,"gregory"]:[4,1,"gregory"]):[2,28,"gregory"],1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before overflow hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated overflow hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["add","subtract"])("retains %s overflow conversion when string admission fails",async method=>{
  const source=`let calls=0;try{new Temporal.PlainDate(2026,1,1).${method}({get days(){calls++;return 1}},
    {overflow:{toString(){calls++;return 10n**100n}}})}catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",2]});
});

it.each(["add","subtract"])("retains %s nested duration readers",async method=>{
  const source=`let calls=0;const value=new Temporal.PlainDate(2026,1,15).${method}({get days(){calls++;
    return Temporal.Duration.from({get days(){calls++;mark();return 1}}).days}});return [value.day,calls]`;
  const expected={ok:true,returnValue:[method==="add"?16:14,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested duration")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested duration")},"re-issue")}})).toMatchObject(expected);
});

it.each(["duration","options"])("validates saved date arithmetic %s progress",async phase=>{
  const source=`return new Temporal.PlainDate(2026,1,1).add(${phase==="duration"?'{days:{valueOf(){mark();return 1}}}':'{days:1}'},
    {overflow:${phase==="options"?'{toString(){mark();return "constrain"}}':'"constrain"'}}).day`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before saved progress")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:2});}
  for(const change of ["phase","index","result","input result","duration","lookup","conversion"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDate.add")!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="skip-duration";
    if(change==="index")input.index=11;
    if(change==="result")state.result="already-added";
    if(change==="input result")input.result="duration";
    if(change==="duration")state.duration="invalid";
    if(change==="lookup")state.lookup=state.input;
    if(change==="conversion")(phase==="duration"?input:heap[state.field.id].entries).conversion="invalid";
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
