import {expect,it} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each(["UTC","1970-01-01T00:00:00+01:00[Europe/Paris]"])("advances zoned replacement of %s through one-step slices",async zone=>{
  const source=`const value=new Temporal.ZonedDateTime(0n,"UTC","gregory"),zone=${JSON.stringify(zone)};await 0;
    const result=value.withTimeZone(zone);return [result.epochNanoseconds,result.timeZoneId,result.calendarId,Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype]`;
  const expected={ok:true,returnValue:[0n,zone==="UTC"?"UTC":"Europe/Paris","gregory",true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("retains the expanded time zone across repeated admission recovery",async()=>{
  const source=`const value=new Temporal.ZonedDateTime(0n,"UTC","gregory");await 0;return value.withTimeZone("+01").timeZoneId`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:"+01:00"});
  for(let cycle=0;cycle<2;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:5})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:"+01:00"});
});

it.each(["branded","alias"])("preserves %s conversion through tiny slices",async kind=>{
  const source=`const value=new Temporal.ZonedDateTime(123n,"UTC","gregory"),method=value.withTimeZone,prototype=Temporal.ZonedDateTime.prototype,
    zone=${kind==="branded"?'new Temporal.ZonedDateTime(0n,"+05:30","buddhist")':'"+05:30"'};
    ${kind==="branded"?'Object.defineProperty(zone,"timeZoneId",{get(){throw new Error("Public read")}});':''}
    Temporal.ZonedDateTime=undefined;await 0;const result=method.call(value,zone);
    return [result.epochNanoseconds,result.timeZoneId,result.calendarId,Object.getPrototypeOf(result)===prototype]`;
  const expected={ok:true,returnValue:[123n,"+05:30","gregory",true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["bad/zone","UTC[bad]","+25:00",""])("preserves invalid zone %j completion across tiny slices",async zone=>{
  const source=`const value=new Temporal.ZonedDateTime(0n,"UTC","gregory"),zone=${JSON.stringify(zone)};await 0;
    try{value.withTimeZone(zone)}catch(error){return error.name}`;
  const expected={ok:true,returnValue:"RangeError"},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("validates saved time-zone parsing progress",async()=>{
  const source=`const value=new Temporal.ZonedDateTime(0n,"UTC","gregory");await 0;return value.withTimeZone("Asia/Tokyo").timeZoneId`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),frame:any;
  expect(await initial).toMatchObject({ok:true,returnValue:"Asia/Tokyo"});
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame" && node.operation==="Temporal.ZonedDateTime.withTimeZone");
    if(frame)break;
  }
  expect(frame).toBeDefined();
  for(const change of ["phase","index","source","timeZone","result"]){
    const invalid=structuredClone(snapshot),state=invalid.heap[frame.state.id].entries;
    if(change==="phase")state.phase="skip-parse";
    if(change==="index")state.index=100;
    if(change==="source")state.source=123;
    if(change==="timeZone")state.timeZone="premature";
    if(change==="result")state.result="already-created";
    await expect(run(source,{snapshot:invalid}),change).rejects.toThrow();
  }
});

it("does not coerce objects or proxy-wrapped zone values",async()=>{
  const source=`const value=new Temporal.ZonedDateTime(0n,"UTC"),zone=new Proxy(value,{get(){throw new Error("Trap read")}});await 0;
    const errors=[];for(const input of [zone,{},null,1])try{value.withTimeZone(input)}catch(error){errors.push(error.name)}return errors`;
  const initial=run(source),snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:["TypeError","TypeError","TypeError","TypeError"]});
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["TypeError","TypeError","TypeError","TypeError"]});
});

it.each(["America/New_York","Asia/Kathmandu","-05:30"])("keeps the instant and calendar when replacing the zone with %s",async zone=>{
  const source=`const value=new Temporal.ZonedDateTime(951793445006007008n,"UTC","buddhist"),zone=${JSON.stringify(zone)};await 0;
    const result=Reflect.apply(value.withTimeZone,value,[zone]);return [result.epochNanoseconds===value.epochNanoseconds,
      result.calendarId===value.calendarId,result.timeZoneId,result!==value]`;
  const expected={ok:true,returnValue:[true,true,zone,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
