import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains ZonedDateTime rounding option getters and conversions across checkpoints",async()=>{
  const source=`const log=[],value=new Temporal.ZonedDateTime(3500000000n,"UTC").round({
    get roundingIncrement(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 2}}},
    get roundingMode(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "floor"}}},
    get smallestUnit(){log.push(5);mark(5);return {toString(){log.push(6);mark(6);return "seconds"}}}});
    return [value.second,log]`;
  const expected={ok:true,returnValue:[2,[1,2,3,4,5,6]]};let snapshot;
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

it.each(["string","object"])("advances ZonedDateTime rounding %s options through one-step slices",async kind=>{
  const source=`const receiver=new Temporal.ZonedDateTime(1500000000n,"UTC");let calls=0;await 0;const value=receiver.round(
    ${kind==="string"?'"second"':'{get smallestUnit(){calls++;return {toString(){calls++;return "second"}}}}'});
    return [value.second,calls,Object.getPrototypeOf(value)===Temporal.ZonedDateTime.prototype]`;
  const expected={ok:true,returnValue:[2,kind==="string"?0:2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["abrupt","increment","mode","unit","divisor"])("preserves %s rounding completion across recovery",async variant=>{
  const source=`const reason={};let calls=0,result;try{result=new Temporal.ZonedDateTime(1500000000n,"UTC").round({
    get roundingIncrement(){calls++;mark();${variant==="abrupt"?'throw reason':`return ${variant==="increment"?'0':variant==="divisor"?'7':'1'}`}},
    roundingMode:${JSON.stringify(variant==="mode"?'invalid':'halfExpand')},smallestUnit:${JSON.stringify(variant==="unit"?'month':'second')}
  }).second}catch(error){result=error===reason?"same":error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":"RangeError",1]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated option getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains nested rounding options across recovery",async()=>{
  const source=`let calls=0;const value=new Temporal.ZonedDateTime(1500000000n,"UTC").round({get smallestUnit(){calls++;
    const nested=new Temporal.ZonedDateTime(1000000000n,"UTC").round({get smallestUnit(){calls++;mark();return "nanosecond"}});
    return nested.second===1?"second":"hour"}});return [value.second,calls]`;
  const expected={ok:true,returnValue:[2,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("validates saved rounding options before recovery",async()=>{
  const source=`return new Temporal.ZonedDateTime(0n,"UTC").round({roundingIncrement:2,roundingMode:"floor",
    smallestUnit:{toString(){mark();return "seconds"}}}).second`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before unit hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:0});}
  for(const change of ["phase","index","increment","mode","missing field","missing conversion","field phase","cursor","result"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="Temporal.ZonedDateTime.round")!;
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

it.each([
  'method.bind(receiver)(options)',
  'Reflect.apply(method,receiver,[options])',
  'new Proxy(method,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}}).call(receiver,options)'
])("resumes an indirect ZonedDateTime rounding call: %s", async expression => {
  const source = `const receiver=new Temporal.ZonedDateTime(86399999000000n,"UTC"),method=receiver.round;
    let calls=0;const options=new Proxy({smallestUnit:'second'},{get(target,key){calls++;mark();return target[key]}});
    const result=${expression};return [result.year,result.month,result.day,result.hour,result.minute,result.second,calls,Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype]`;
  const entered = Promise.withResolvers<void>();
  const task = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  let snapshot;
  await Promise.race([entered.promise, task.then(() => {throw new Error("Completed before option read");})]);
  try {await task.pause(); snapshot = JSON.parse(await dump(task));}
  finally {task.resume(); expect(await task).toMatchObject({ok: true, returnValue: [1970, 1, 2, 0, 0, 0, 3, true]});}
  for (let cycle = 0; cycle < 2; cycle++) {
    let calls = 0;
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {calls++;}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: [1970, 1, 2, 0, 0, 0, 3, true]});
    expect(calls).toBe(2);
  }
});

it("preserves day rounding and non-ISO calendars through one-step slices",async()=>{
  const source=`const receiver=new Temporal.ZonedDateTime(1735668000000000000n,"America/New_York","gregory");
    await 0;const result=receiver.round("day");return [result.year,result.month,result.day,result.hour,result.calendarId,result.timeZoneId]`;
  const expected={ok:true,returnValue:[2025,1,1,0,"gregory","America/New_York"]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["roundingMode","smallestUnit"])("retains %s conversion through repeated string admission failures",async key=>{
  const source=`let calls=0;try{new Temporal.ZonedDateTime(0n,"UTC").round({smallestUnit:"second",
    ["${key}"]:{toString(){calls++;return 10n**100n}}})}catch(error){return [error.name,calls]}`;
  let snapshot;
  for(let cycle=0;cycle<3;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:64})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",1]});
});

it.each([
  ["2021-03-14T12:15-04:00[America/New_York]","day","2021-03-14T00:00:00-05:00[America/New_York]"],
  ["2021-11-07T11:45-05:00[America/New_York]","day","2021-11-08T00:00:00-05:00[America/New_York]"],
  ["2021-03-14T01:59:45-05:00[America/New_York]","minute","2021-03-14T03:00:00-04:00[America/New_York]"],
  ["2021-11-07T01:29:45-05:00[America/New_York]","minute","2021-11-07T01:30:00-05:00[America/New_York]"]
])("preserves offset-transition rounding for %s",async(input,unit,expected)=>{
  const source=`let calls=0;const value=Temporal.ZonedDateTime.from(${JSON.stringify(input)}).round({
    get smallestUnit(){calls++;mark();return ${JSON.stringify(unit)}}});return [value.toString(),calls]`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[expected,1]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated option hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[expected,1]});
});
