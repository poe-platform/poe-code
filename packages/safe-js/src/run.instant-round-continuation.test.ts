import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains Instant rounding option getters and conversions across checkpoints",async()=>{
  const source=`const log=[],value=new Temporal.Instant(3500000000n).round({
    get roundingIncrement(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 2}}},
    get roundingMode(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "floor"}}},
    get smallestUnit(){log.push(5);mark(5);return {toString(){log.push(6);mark(6);return "seconds"}}}});
    return [value.epochNanoseconds,log]`;
  const expected={ok:true,returnValue:[2000000000n,[1,2,3,4,5,6]]};let snapshot;
  for(const stop of [1,2,3,4,5,6]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated rounding option");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before rounding option")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated rounding hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["string","object"])("advances Instant rounding %s options through one-step slices",async kind=>{
  const source=`const receiver=new Temporal.Instant(1500000000n);let calls=0;await 0;const value=receiver.round(
    ${kind==="string"?'"second"':'{get smallestUnit(){calls++;return {toString(){calls++;return "second"}}}}'});
    return [value.epochNanoseconds,calls,Object.getPrototypeOf(value)===Temporal.Instant.prototype]`;
  const expected={ok:true,returnValue:[2000000000n,kind==="string"?0:2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["abrupt","increment","mode","unit","divisor","range","negative"])("preserves %s rounding completion across recovery",async variant=>{
  const source=`const reason={};let calls=0,result;try{result=new Temporal.Instant(${variant==="range"?'8640000000000000000000n':variant==="negative"?'-1500000000n':'1500000000n'}).round({
    get roundingIncrement(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${variant==="increment"?'0':variant==="divisor"?'7':'1'}`}},
    roundingMode:${JSON.stringify(variant==="mode"?'invalid':'halfExpand')},smallestUnit:${JSON.stringify(variant==="unit"?'day':'second')}
  }).epochNanoseconds}catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":variant==="negative"?-1000000000n:variant==="range"?8640000000000000000000n:"RangeError",1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated option getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains nested rounding options across recovery",async()=>{
  const source=`let calls=0;const value=new Temporal.Instant(1500000000n).round({get smallestUnit(){calls++;
    const nested=new Temporal.Instant(1n).round({get smallestUnit(){calls++;mark();return "nanosecond"}});
    return nested.epochNanoseconds===1n?"second":"hour"}});return [value.epochNanoseconds,calls]`;
  const expected={ok:true,returnValue:[2000000000n,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("validates saved rounding options before recovery",async()=>{
  const source=`return new Temporal.Instant(0n).round({roundingIncrement:2,roundingMode:"floor",
    smallestUnit:{toString(){mark();return "seconds"}}}).epochNanoseconds`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before unit hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:0n});}
  for(const change of ["phase","index","increment","mode","missing field","missing conversion","field phase","cursor","result"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="Temporal.Instant.round")!;
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    if(change==="phase")state.phase="skip-options";
    if(change==="index")state.index=4;
    if(change==="increment")heap[state.normalized.id].entries.roundingIncrement=0;
    if(change==="mode")heap[state.normalized.id].entries.roundingMode="bad";
    if(change==="missing field")delete state.field;
    if(change==="missing conversion")delete field.conversion;
    if(change==="field phase")field.phase="done";
    if(change==="cursor")field.cursor=-1;
    if(change==="result")state.result="already-rounded";
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toThrow();
  }
});
