import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it.each(["PlainDate","PlainDateTime"])("retains %s constructor conversions across successive checkpoints",async kind=>{
  const source=`const log=[];const value=new Temporal.${kind}({get valueOf(){log.push("get");mark(1);return function(){log.push("year");mark(2);return 2000}}},
    {valueOf(){log.push("month");mark(3);return 2}},3);return [value.year,value.month,value.day,log]`;
  const expected={ok:true,returnValue:[2000,2,3,["get","year","month"]]};let snapshot;
  for(const stop of [1,2,3]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated Temporal constructor conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested conversion")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["PlainDate","PlainDateTime"])("retains %s result during custom prototype lookup",async kind=>{
  const source=`const prototype={};let calls=0;const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark();return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Temporal.${kind},[{valueOf(){calls++;return 2000}},2,3],target);
    return [Object.getPrototypeOf(value)===prototype,calls,Temporal.${kind}.prototype.toString.call(value)]`;
  const expected={ok:true,returnValue:[true,1,kind==="PlainDate"?"2000-02-03":"2000-02-03T00:00:00"]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before prototype lookup")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(const change of ["field","calendar"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation===`Temporal.${kind}.create`);
    const progress=heap[frame.state.id].entries;
    if(change==="field")heap[progress.fields.id].entries.isoMonth=99;
    else{progress.calendar="not-a-calendar";progress.cursor=progress.calendar.length;}
    expect(()=>restore(invalid,{source,bindings:{mark:()=>{}}}),change).toThrow(SnapshotValidationError);
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated prototype lookup")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["PlainDate","PlainDateTime"])("advances %s numeric conversions and calendar parsing through small step slices",async kind=>{
  const source=`let calls=0;await 0;const value=new Temporal.${kind}({valueOf(){calls++;return 2000}},{toString(){calls++;return "2"}},3);
    return [value.year,value.month,value.day,calls,Object.getPrototypeOf(value)===Temporal.${kind}.prototype]`;
  const expected={ok:true,returnValue:[2000,2,3,2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["PlainDate","PlainDateTime"].flatMap(kind=>["fraction","range","nonfinite","abrupt","calendar","nested"].map(variant=>({kind,variant}))))(
  "preserves $kind $variant constructor behavior after recovery",async({kind,variant})=>{
  const calendar=variant==="calendar"?'{toString(){throw new Error("Calendar must not be coerced")}}':'"iso8601"';
  const source=`const failure={},log=[];let result;
    try{const value=new Temporal.${kind}(2000.75,{valueOf(){log.push("month");
      ${variant==="nested"?`return new Temporal.${kind}(2000,{valueOf(){mark();return 2.75}},1).month`:
        'mark();'+(variant==="abrupt"?'throw failure':`return ${variant==="nonfinite"?'Infinity':variant==="range"?'13':'2.75'}`)}
    }},{valueOf(){log.push("day");return 3.75}},${kind==="PlainDateTime"?'undefined,undefined,undefined,undefined,undefined,undefined,':''}${calendar});
    result=[value.year,value.month,value.day]}catch(error){result=error===failure?true:error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?true:variant==="calendar"?"TypeError":["nonfinite","range"].includes(variant)?"RangeError":[2000,2,3],
    ["month",...(["nonfinite","abrupt"].includes(variant)?[]:["day"])]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["PlainDate","PlainDateTime"])("resumes %s calendar rejection through tiny budget slices",async kind=>{
  const source=`let calls=0;await 0;try{new Temporal.${kind}({valueOf(){calls++;return 2000}},2,3,
    ${kind==="PlainDateTime"?'0,0,0,0,0,0,':''}"not-a-calendar")}catch(error){return [calls,error.name]}`;
  const expected={ok:true,returnValue:[1,"RangeError"]};const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains optional PlainDateTime fields, defaults and negative zero across recovery",async()=>{
  const source=`const value=new Temporal.PlainDateTime(2000,2,3,undefined,-0.5,undefined,undefined,
    {valueOf(){mark(1);return 7.9}},{valueOf(){mark(2);return 8.9}});
    return [value.hour,value.minute,Object.is(value.minute,-0),value.second,value.millisecond,value.microsecond,value.nanosecond]`;
  const expected={ok:true,returnValue:[0,0,false,0,0,7,8]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>();const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated optional field");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before optional field")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated optional field")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["PlainDate","PlainDateTime"].flatMap(kind=>["subclass","bound"].map(form=>({kind,form}))))(
  "restores $form $kind constructors",async({kind,form})=>{
  const source=`${form==="subclass"?`class C extends Temporal.${kind}{}`:`const C=Temporal.${kind}.bind(null,2000)`};
    const value=new C({valueOf(){mark();return ${form==="subclass"?2000:2}}},${form==="subclass"?'2,3':'3'});
    return [value.year,value.month,value.day,value instanceof C,value instanceof Temporal.${kind}]`;
  const expected={ok:true,returnValue:[2000,2,3,true,true]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before constructor hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains a PlainDate zero year while converting the month",async()=>{
  const source=`const value=new Temporal.PlainDate(-0.5,{valueOf(){mark();return 1}},1);return [value.year,Object.is(value.year,-0)]`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await entered.promise;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[0,false]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated month conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[0,false]});
});
