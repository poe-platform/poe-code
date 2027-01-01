import {expect,it} from "vitest";
import {Budget,dump,run} from "./index.js";

it.each(["buddhist","2026-01-01[u-ca=buddhist]"])("advances zoned calendar %s through one-step slices",async calendar=>{
  const source=`const value=new Temporal.ZonedDateTime(951793445006007008n,"UTC"),calendar=${JSON.stringify(calendar)};await 0;
    const result=value.withCalendar(calendar);return [result.year,result.month,result.day,result.hour,result.minute,result.second,result.millisecond,result.microsecond,result.nanosecond,result.calendarId,result!==value,Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype]`;
  const expected={ok:true,returnValue:[2543,2,29,3,4,5,6,7,8,"buddhist",true,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("recovers canonical calendar string admission",async()=>{
  const source=`return new Temporal.ZonedDateTime(1767236645006007008n,"UTC").withCalendar("islamicc").calendarId`;
  const task=run(source,{budget:new Budget({stringLength:8})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++){
    const resumed=run(source,{snapshot,budget:new Budget({stringLength:8})});await expect(resumed).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(resumed,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:"islamic-civil"});
});

it.each(["invalid","2026-01-01[u-ca=invalid]","",null,1])("preserves invalid calendar %j through tiny slices",async calendar=>{
  const source=`const value=new Temporal.ZonedDateTime(1767236645006007008n,"UTC"),calendar=${JSON.stringify(calendar)};await 0;
    try{value.withCalendar(calendar)}catch(error){return error.name}`;
  const expected={ok:true,returnValue:typeof calendar==="string"?"RangeError":"TypeError"},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<70;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  'new Temporal.PlainDate(2000,1,1,"buddhist")',
  'new Temporal.PlainDateTime(2000,1,1,0,0,0,0,0,0,"buddhist")',
  'new Temporal.PlainMonthDay(1,1,"buddhist")',
  'new Temporal.PlainYearMonth(2000,1,"buddhist")',
  'new Temporal.ZonedDateTime(0n,"UTC","buddhist")',
])("keeps branded calendar slots from %s",async calendar=>{
  const source=`class SubDate extends Temporal.ZonedDateTime{};const value=new SubDate(951793445006007008n,"UTC"),calendar=${calendar},prototype=Temporal.ZonedDateTime.prototype;
    const method=new Proxy(value.withCalendar.bind(value),{});for(const object of [calendar,value])for(const key of ["calendarId","year","toString","constructor","timeZoneId","epochNanoseconds"])
      Object.defineProperty(object,key,{get(){throw new Error("Public read")}});Temporal.ZonedDateTime=undefined;await 0;
    const result=method(calendar);return [result.year,result.day,result.hour,result.nanosecond,Object.getPrototypeOf(result)===prototype,result instanceof SubDate,result!==value]`;
  const expected={ok:true,returnValue:[2543,29,3,8,true,false,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<50;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("does not coerce calendar objects or proxy-wrapped Temporal values",async()=>{
  const source=`const date=new Temporal.ZonedDateTime(1767236645006007008n,"UTC"),calendar=new Proxy(new Temporal.PlainDate(2000,1,1),{get(){throw new Error("Trap read")}});await 0;
    const errors=[];for(const receiver of [date,{}])try{date.withCalendar.call(receiver,calendar)}catch(error){errors.push(error.name)}return errors`;
  const initial=run(source),snapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:["TypeError","TypeError"]});
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["TypeError","TypeError"]});
});

it("validates saved calendar conversion progress",async()=>{
  const source=`const date=new Temporal.ZonedDateTime(1767236645006007008n,"UTC");await 0;return date.withCalendar("buddhist").calendarId`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),frame:any;
  expect(await initial).toMatchObject({ok:true,returnValue:"buddhist"});
  for(let slice=0;slice<30;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Temporal.ZonedDateTime.withCalendar");
    if(frame)break;
  }
  expect(frame).toBeDefined();
  for(const change of ["phase","cursor","result","lookup"]){
    const invalid=structuredClone(snapshot),state=invalid.heap[frame.state.id].entries;
    if(change==="phase")state.phase="install";
    if(change==="cursor")state.cursor=-1;
    if(change==="result")state.result="date";
    if(change==="lookup")state.lookup=frame.state;
    await expect(run(source,{snapshot:invalid}),change).rejects.toThrow();
  }
});

it.each(["America/New_York","Asia/Kathmandu","-05:30"])("preserves instant and zone %s across calendar replacement",async zone=>{
  const source=`const value=new Temporal.ZonedDateTime(951793445006007008n,${JSON.stringify(zone)}),calendar="buddhist";await 0;
    const result=Reflect.apply(value.withCalendar,value,[calendar]);return [result.epochNanoseconds===value.epochNanoseconds,
      result.timeZoneId===value.timeZoneId,result.offset===value.offset,result.calendarId,result!==value]`;
  const expected={ok:true,returnValue:[true,true,true,"buddhist",true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});
