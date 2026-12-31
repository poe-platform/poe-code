import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["compare","equals"])("retains ZonedDateTime %s conversions through checkpoints",async method=>{
  const source=`const log=[],input={year:2026,month:1,day:1,timeZone:'UTC',get hour(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 1}}}};
    const result=${method==="compare"?'Temporal.ZonedDateTime.compare(input,{year:2026,month:1,day:1,timeZone:"UTC",get hour(){log.push(3);mark(3);return 2}})':'Temporal.ZonedDateTime.from("2026-01-01T01:00[UTC]").equals(input)'};return [result,log]`;
  const stops=method==="compare"?[1,2,3]:[1,2],expected={ok:true,returnValue:[method==="compare"?-1:true,stops]};let snapshot;
  for(const stop of stops){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated zoned conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}})).toMatchObject(expected);
});

it.each(["compare","equals"])("preserves repeated single-step checkpoints during ZonedDateTime %s string parsing",async method=>{
  const source=`const value=Temporal.ZonedDateTime.from('2026-01-01T00:00[UTC]');await 0;return ${method==="compare"?'Temporal.ZonedDateTime.compare("2026-01-01T00:00[UTC]","2026-01-01T01:00[UTC]")':'value.equals("2026-01-01T00:00[UTC]")'}`;
  const expected={ok:true,returnValue:method==="compare"?-1:true},initial=run(source);let snapshot=JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<8;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject(expected);
});

it("converts an aliased zoned input once for each comparison argument",async()=>{
  const source=`let calls=0;const input={year:2026,month:1,timeZone:'UTC',get day(){calls++;mark(calls);return calls}};return [Temporal.ZonedDateTime.compare(input,input),calls]`;
  let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error('Repeated input');if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before conversion')})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[-1,2]});}
  }
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated input')},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[-1,2]});
});

it.each(["first","second","equals"])("retains abrupt %s zoned input completion",async position=>{
  const source=`const reason={},log=[],input={year:2026,month:1,timeZone:'UTC',get day(){log.push('input');mark();throw reason}};
    const first={year:2026,month:1,timeZone:'UTC',get day(){log.push('first');return 1}};
    try{${position==="equals"?'new Temporal.ZonedDateTime(0n,"UTC").equals(input)':position==="first"?'Temporal.ZonedDateTime.compare(input,first)':'Temporal.ZonedDateTime.compare(first,input)'}}catch(e){return [e===reason,log]}`;
  const expected={ok:true,returnValue:[true,position==="second"?["first","input"]:["input"]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before conversion')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated input')},"re-issue")}})).toMatchObject(expected);
});

it("keeps nested zoned comparison conversion state",async()=>{
  const source=`let calls=0;const result=Temporal.ZonedDateTime.compare({year:2026,month:1,timeZone:'UTC',get day(){calls++;
    return new Temporal.ZonedDateTime(0n,'UTC').equals({year:1970,month:1,timeZone:'UTC',get day(){calls++;mark();return 1}})?1:2}},'2026-01-02[UTC]');return [result,calls]`;
  const expected={ok:true,returnValue:[-1,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before conversion')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated input')},"re-issue")}})).toMatchObject(expected);
});

it.each([
  'method.bind(null)(first,second)',
  'Reflect.apply(method,null,[first,second])',
  'new Proxy(method,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}})(first,second)'
])("restores an indirectly invoked zoned comparison: %s",async expression=>{
  const source=`let calls=0;const method=Temporal.ZonedDateTime.compare,first={year:2026,month:1,timeZone:'UTC',get day(){calls++;return 1}},
    second={year:2026,month:1,timeZone:'UTC',get day(){calls++;mark();return 2}};return [${expression},calls]`;
  const expected={ok:true,returnValue:[-1,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error('Completed before conversion')})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error('Repeated input')},"re-issue")}})).toMatchObject(expected);
});
