import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

const factories=[
  {name:"from",input:'"1970-01-01T00:00:00.001Z"',hint:"string",expected:1000000n},
  {name:"fromEpochMilliseconds",input:"1",hint:"number",expected:1000000n},
  {name:"fromEpochNanoseconds",input:'"1234567890"',hint:"number",expected:1234567890n}
];
it.each(factories)("retains $name conversion hooks across checkpoints",async({name,input,hint,expected})=>{
  const source=`let calls=0;const value=Temporal.Instant.${name}({get [Symbol.toPrimitive](){calls++;mark(1);return function(hint){
    calls++;mark(2);if(hint!=="${hint}")throw new Error("Wrong hint");return ${input}}}});return [value.epochNanoseconds,calls]`;
  let snapshot;
  for(const stop of [1,2]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated factory conversion");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[expected,2]});}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[expected,2]});
});

it.each(factories)("advances $name under small step budgets",async({name,input,expected})=>{
  const source=`let calls=0;await 0;const value=Temporal.Instant.${name}({[Symbol.toPrimitive](){calls++;return ${input}}});return [value.epochNanoseconds,calls]`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:[expected,1]});
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[expected,1]});
});

it.each(factories.flatMap(factory=>["abrupt","symbol","range"].map(variant=>({...factory,variant}))))(
  "preserves $name $variant completion across restore",async({name,variant})=>{
  const input=variant==="symbol"?'Symbol()':name==="from"?'"not a date"':name==="fromEpochMilliseconds"?'Infinity':'8640000000000000000001n';
  const source=`const reason={};let calls=0,result;try{Temporal.Instant.${name}({[Symbol.toPrimitive](){calls++;mark();
    ${variant==="abrupt"?'throw reason':`return ${input}`}}})}catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected=variant==="abrupt"?"same":variant==="symbol"?"TypeError":"RangeError";
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[expected,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated conversion")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[expected,1]});
});

it.each(["Instant","ZonedDateTime"])("copies branded %s values without invoking hooks under small slices",async kind=>{
  const source=`const original=new Temporal.${kind}(12n${kind==="ZonedDateTime"?',"UTC"':''});
    original[Symbol.toPrimitive]=()=>{throw new Error("Unexpected conversion")};await 0;
    const value=Temporal.Instant.from(original);return [value!==original,value.epochNanoseconds,Object.getPrototypeOf(value)===Temporal.Instant.prototype]`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject({ok:true,returnValue:[true,12n,true]});
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[true,12n,true]});
});

it.each(factories)("rejects $name saved child calls without conversion state",async({name,input})=>{
  const source=`return Temporal.Instant.${name}({[Symbol.toPrimitive](){mark();return ${input}}}).epochNanoseconds`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect((await task).ok).toBe(true);}
  const frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame" && node.operation===`Temporal.Instant.${name}`) as any;
  expect(frame.call).toBeDefined();const state=snapshot.heap[frame.state.id].entries;
  expect(state.conversion).toBeDefined();delete state.conversion;
  await expect(run(source,{snapshot,bindings:{mark:declareHostOperation(()=>undefined,"re-issue")}})).rejects.toThrow("Unexpected Instant factory child call");
});
