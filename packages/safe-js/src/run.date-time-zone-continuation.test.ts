import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["get","coerce"])("retains a completed disambiguation %s hook",async stop=>{
  const source=`let calls=0;const options={get disambiguation(){calls++;delete this.disambiguation;mark('get');
    return {toString(){calls++;delete this.toString;mark('coerce');return 'later'}}}};
    const value=new Temporal.PlainDateTime(2021,11,7,1,30,0,0,0,0,'gregory');
    const result=value.toZonedDateTime('America/New_York',options);return [result.hour,result.offset,result.calendarId,calls]`;
  const expected={ok:true,returnValue:[1,"-05:00","gregory",2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation((phase:string)=>{if(phase===stop)entered.resolve()},"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation((phase:string)=>{
    if(phase===stop || stop==="coerce")throw new Error("Repeated option hook");
  },"re-issue")}})).toMatchObject(expected);
});

it.each(["UTC","+01","1970-01-01T00:00[Europe/Paris]"])("advances zone %s through bounded execution slices",async zone=>{
  const source=`const value=new Temporal.PlainDateTime(2000,1,1,12,34,56,0,0,0,'gregory'),zone=${JSON.stringify(zone)};await 0;
    const result=value.toZonedDateTime(zone);return [result.hour,result.minute,result.second,result.timeZoneId,result.calendarId]`;
  const expected={ok:true,returnValue:[12,34,56,zone==="UTC"?"UTC":zone==="+01"?"+01:00":"Europe/Paris","gregory"]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<90;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains the expanded zone across repeated string failures",async()=>{
  const source=`const value=new Temporal.PlainDateTime(2000,1,1);await 0;return value.toZonedDateTime('+01').timeZoneId`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:"+01:00"});
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:5})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:"+01:00"});
});

it("retains completed disambiguation coercion across repeated string failures",async()=>{
  const source=`const value=new Temporal.PlainDateTime(2000,1,1),mode='compatible';let calls=0;await 0;
    const result=value.toZonedDateTime('UTC',{get disambiguation(){calls++;return {toString(){calls++;return mode}}}});
    return [result.hour,calls]`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:[0,2]});
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:9})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:[0,2]});
});

it.each(["get","coerce"])("preserves abrupt %s completion and finally",async phase=>{
  const source=`const reason={},log=[];let same;try{new Temporal.PlainDateTime(2000,1,1).toZonedDateTime('UTC',{
    get disambiguation(){log.push('get');${phase==="get"?"mark();throw reason":"return {toString(){log.push('coerce');mark();throw reason}}"}}})}
    catch(error){same=error===reason}finally{log.push('finally')}return [same,log]`;
  const expected={ok:true,returnValue:[true,phase==="get"?["get","finally"]:["get","coerce","finally"]]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option hook")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated option hook")},"re-issue")}})).toMatchObject(expected);
});

it("preserves nested conversion, captured methods and branded zone slots",async()=>{
  const source=`class Sub extends Temporal.PlainDateTime{};const value=new Sub(2000,1,1,12,34,56,123,456,789,'buddhist'),
    zone=new Temporal.ZonedDateTime(0n,'+05:30'),prototype=Temporal.ZonedDateTime.prototype,method=new Proxy(value.toZonedDateTime.bind(value),{});
    for(const key of ['year','hour','calendarId','constructor'])Object.defineProperty(value,key,{get(){throw 'shadow'}});
    Object.defineProperty(zone,'timeZoneId',{get(){throw 'zone'}});Temporal.ZonedDateTime=undefined;let calls=0;
    const result=method(zone,{get disambiguation(){calls++;method('UTC',{get disambiguation(){calls++;mark();return 'compatible'}});return 'later'}});
    return [result.hour,result.minute,result.second,result.millisecond,result.microsecond,result.nanosecond,result.calendarId,
      result.timeZoneId,Object.getPrototypeOf(result)===prototype,calls]`;
  const expected={ok:true,returnValue:[12,34,56,123,456,789,"buddhist","+05:30",true,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested option")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested option")},"re-issue")}})).toMatchObject(expected);
});

it.each([
  ["2021-11-07T01:30","earlier","2021-11-07T05:30:00Z"],
  ["2021-11-07T01:30","later","2021-11-07T06:30:00Z"],
  ["2021-03-14T02:30","earlier","2021-03-14T06:30:00Z"],
  ["2021-03-14T02:30","later","2021-03-14T07:30:00Z"],
  ["2021-11-07T01:30","reject","RangeError"],
  ["2021-03-14T02:30","reject","RangeError"],
])("preserves %s %s disambiguation across restore",async(input,mode,output)=>{
  const source=`const value=Temporal.PlainDateTime.from(${JSON.stringify(input)});let calls=0,result;
    try{result=value.toZonedDateTime('America/New_York',{get disambiguation(){calls++;mark();return '${mode}'}}).toInstant().toString()}
    catch(error){result=error.name}return [result,calls]`;
  const expected={ok:true,returnValue:[output,1]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before option getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated option getter")},"re-issue")}})).toMatchObject(expected);
});

it("validates saved zone and disambiguation progress",async()=>{
  const source=`return new Temporal.PlainDateTime(2000,1,1).toZonedDateTime('UTC',{disambiguation:{toString(){mark();return 'compatible'}}}).hour`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:0});}
  for(const change of ["phase","index","source","zone","field","conversion","result"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDateTime.toZonedDateTime");
    expect(frame).toBeDefined();const state=heap[frame.state.id].entries;
    if(change==="phase")state.phase="install";
    if(change==="index")state.index=1;
    if(change==="source")state.source="UTC";
    if(change==="zone")state.timeZone=7;
    if(change==="field")delete state.field;
    if(change==="conversion")delete heap[state.field.id].entries.conversion;
    if(change==="result")state.result="ready";
    await expect(run(source,{snapshot:invalid}),change).rejects.toThrow();
  }
});
