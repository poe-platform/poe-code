import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains date-to-date-time getters and coercions across checkpoints",async()=>{
  const source=`const log=[],value=new Temporal.PlainDate(2026,1,1,"gregory").toPlainDateTime({
    get hour(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 2}}},
    get minute(){log.push(3);mark(3);return 3}});return [value.hour,value.minute,value.calendarId,log]`;
  const expected={ok:true,returnValue:[2,3,"gregory",[1,2,3]]};let snapshot;
  for(const stop of [1,2,3]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated time field");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time field")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated time field")},"re-issue")}})).toMatchObject(expected);
});

it.each(["string","object","default"])("advances %s time input through tiny slices",async kind=>{
  const source=`const receiver=new Temporal.PlainDate(2026,1,1);let calls=0;await 0;const value=receiver.toPlainDateTime(
    ${kind==="string"?'"02:03:04.005006007"':kind==="object"?'{get hour(){calls++;return {valueOf(){calls++;return 2}}},minute:3,second:4,millisecond:5,microsecond:6,nanosecond:7}':''});
    return [value.hour,value.minute,value.nanosecond,calls,Object.getPrototypeOf(value)===Temporal.PlainDateTime.prototype]`;
  const expected={ok:true,returnValue:[kind==="default"?0:2,kind==="default"?0:3,kind==="default"?0:7,kind==="object"?2:0,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["abrupt","nonfinite","constrain-high","constrain-low","fractional","bigint"])("preserves %s time input completion",async variant=>{
  const source=`const reason={};let calls=0,result;try{const value=new Temporal.PlainDate(2026,1,1).toPlainDateTime({
    get hour(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${variant==="nonfinite"?'Infinity':variant==="constrain-high"?'25':variant==="constrain-low"?'-1':variant==="fractional"?'2.9':'1n'}`}}});result=value.hour}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="nonfinite"?"RangeError":variant==="bigint"?"TypeError":variant==="constrain-high"?23:variant==="constrain-low"?0:2,1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated time getter")},"re-issue")}})).toMatchObject(expected);
});

it.each(["new Temporal.PlainTime(2)","new Temporal.PlainDateTime(2000,1,1,2)","new Temporal.ZonedDateTime(7200000000000n,'UTC')"])("uses branded time input slots: %s",async expression=>{
  const source=`const receiver=new Temporal.PlainDate(2026,1,1,"gregory"),input=${expression};
    Object.defineProperty(input,"hour",{get(){throw new Error("Unexpected time getter")}});await 0;
    const value=receiver.toPlainDateTime(input);return [value.year,value.day,value.hour,value.calendarId]`;
  const expected={ok:true,returnValue:[2026,1,2,"gregory"]},task=run(source),snapshot=JSON.parse(await dump(task));expect(await task).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});

it("retains nested time readers",async()=>{
  const source=`let calls=0;const value=new Temporal.PlainDate(2026,1,1).toPlainDateTime({get hour(){calls++;
    return Temporal.PlainTime.from({get hour(){calls++;mark();return 2}}).hour}});return [value.hour,calls]`;
  const expected={ok:true,returnValue:[2,2]},entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested time getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested time getter")},"re-issue")}})).toMatchObject(expected);
});

it("validates date-to-date-time input progress",async()=>{
  const source=`return new Temporal.PlainDate(2026,1,1).toPlainDateTime({hour:{valueOf(){mark();return 2}}}).hour`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")},task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before time coercion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:2});}
  for(const change of ["phase","cursor","result","field","conversion","date field"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDate.toPlainDateTime")!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==="phase")state.phase="done";
    if(change==="cursor")state.cursor=-1;
    if(change==="result")state.result="already-created";
    if(change==="field")state.index=6;
    if(change==="conversion")field.conversion="invalid";
    if(change==="date field")heap[state.normalized.id].entries.year=2026;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
