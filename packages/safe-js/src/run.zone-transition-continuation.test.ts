import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

const cases=[
  {direction:"next",zone:"America/New_York",epoch:1636264800000000000n},
  {direction:"previous",zone:"America/New_York",epoch:1615705200000000000n},
  {direction:"next",zone:"UTC",epoch:null}
];

it.each(cases)("retains $direction transition hooks in $zone",async({direction,zone,epoch})=>{
  const source=`let calls=0;const value=new Temporal.ZonedDateTime(1622548800000000000n,"${zone}","buddhist");
    const result=value.getTimeZoneTransition({get direction(){calls++;mark(1);return {toString(){calls++;mark(2);return "${direction}"}}}});
    return [result?.epochNanoseconds ?? null,result?.calendarId ?? null,result?.timeZoneId ?? null,
      result===null || Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype,calls]`;
  const expected={ok:true,returnValue:[epoch,epoch===null?null:"buddhist",epoch===null?null:zone,true,2]};let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated direction hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before direction hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:3}),bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated direction hook")},"re-issue")}});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated direction hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(cases)("advances $direction transition in $zone through one-step slices",async({direction,zone,epoch})=>{
  const source=`const value=new Temporal.ZonedDateTime(1622548800000000000n,"${zone}");let calls=0;await 0;
    const result=value.getTimeZoneTransition({get direction(){calls++;return {toString(){calls++;return "${direction}"}}}});
    return [result?.epochNanoseconds ?? null,calls]`;
  const expected={ok:true,returnValue:[epoch,2]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["abrupt","missing","invalid","symbol"])("preserves %s direction completion in fixed zones",async variant=>{
  const source=`const reason={};let calls=0,result;try{new Temporal.ZonedDateTime(0n,"+05:30").getTimeZoneTransition({
    get direction(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${variant==="missing"?'undefined':variant==="symbol"?'Symbol()':'"future"'}`}}})}
    catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="symbol"?"TypeError":"RangeError",1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before direction getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated direction getter")},"re-issue")}})).toMatchObject(expected);
});

it.each([
  'method.bind(value)(options)',
  'Reflect.apply(method,value,[options])',
  'new Proxy(method,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}}).call(value,options)'
])("retains indirect transition lookup: %s",async expression=>{
  const source=`const value=new Temporal.ZonedDateTime(1622548800000000000n,"America/New_York"),method=value.getTimeZoneTransition;
    let calls=0;const options={get direction(){calls++;mark();return "next"}};return [${expression}.epochNanoseconds,calls]`;
  const expected={ok:true,returnValue:[1636264800000000000n,1]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before direction getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated direction getter")},"re-issue")}})).toMatchObject(expected);
});

it("retains nested direction conversion",async()=>{
  const source=`const value=new Temporal.ZonedDateTime(1622548800000000000n,"America/New_York");let calls=0;
    const result=value.getTimeZoneTransition({get direction(){calls++;
      const nested=value.getTimeZoneTransition({get direction(){calls++;mark();return "previous"}});
      return nested.epochNanoseconds<value.epochNanoseconds?"next":"previous"}});return [result.epochNanoseconds,calls]`;
  const expected={ok:true,returnValue:[1636264800000000000n,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested getter")},"re-issue")}})).toMatchObject(expected);
});

it("validates saved direction progress",async()=>{
  const source=`return new Temporal.ZonedDateTime(0n,"UTC").getTimeZoneTransition({direction:{toString(){mark();return "next"}}})`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:null});}
  for(const change of ["phase","missing field","missing conversion","cursor","result"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="Temporal.ZonedDateTime.getTimeZoneTransition")!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==="phase")state.phase="skip-direction";
    if(change==="missing field")delete state.field;
    if(change==="missing conversion")delete field.conversion;
    if(change==="cursor")field.cursor=-1;
    if(change==="result")state.result=null;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toThrow();
  }
});

it.each(cases)("retains primitive $direction direction for $zone through string admission",async({direction,zone,epoch})=>{
  const source=`let calls=0;const value=new Temporal.ZonedDateTime(1622548800000000000n,"${zone}"),direction="${direction}";
    calls++;await 0;return [value.getTimeZoneTransition(direction)?.epochNanoseconds ?? null,calls]`;
  const expected={ok:true,returnValue:[epoch,1]},initial=run(source);let snapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject(expected);
});
