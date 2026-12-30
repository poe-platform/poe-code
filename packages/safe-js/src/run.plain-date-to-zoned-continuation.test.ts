import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains zone and time getters through repeated checkpoints",async()=>{
  const source=`const log=[],value=new Temporal.PlainDate(2026,1,1,"gregory").toZonedDateTime({
    get timeZone(){log.push(1);mark(1);return "UTC"},get plainTime(){log.push(2);mark(2);return {
      get hour(){log.push(3);mark(3);return {valueOf(){log.push(4);mark(4);return 2}}}}}});
    return [value.hour,value.calendarId,value.timeZoneId,log]`;
  const expected={ok:true,returnValue:[2,"gregory","UTC",[1,2,3,4]]};let snapshot;
  for(const stop of [1,2,3,4]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated zoned conversion hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before zoned conversion hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated zoned conversion hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["string","object"])("advances %s zone and time input through one-step slices",async kind=>{
  const source=`const receiver=new Temporal.PlainDate(2026,1,1);let calls=0;await 0;
    const value=receiver.toZonedDateTime(${kind==="string"?'"+01:00"':'{get timeZone(){calls++;return "+01:00"},get plainTime(){calls++;return {get hour(){calls++;return 2}}}}'});
    return [value.hour,value.timeZoneId,calls,Object.getPrototypeOf(value)===Temporal.ZonedDateTime.prototype]`;
  const expected={ok:true,returnValue:[kind==="string"?0:2,"+01:00",kind==="string"?0:3,true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  ['"America/Sao_Paulo"',2015,10,18,1,"-02:00"],
  ['{timeZone:"America/New_York",plainTime:"01:30"}',2021,11,7,1,"-04:00"],
  ['{timeZone:new Temporal.ZonedDateTime(0n,"+05:30"),plainTime:new Temporal.PlainTime(5)}',2026,1,1,5,"+05:30"],
  ['{timeZone:"UTC",plainTime:new Temporal.PlainDateTime(2000,2,3,4)}',2026,1,1,4,"+00:00"],
  ['{timeZone:"UTC",plainTime:{hour:99}}',2026,1,1,23,"+00:00"],
] as const)("keeps zone transition and time conversion for %s",async(input,year,month,day,hour,offset)=>{
  const source=`const receiver=new Temporal.PlainDate(${year},${month},${day},"gregory"),input=${input},prototype=Temporal.ZonedDateTime.prototype;
    const method=receiver.toZonedDateTime.bind(receiver);Temporal.ZonedDateTime=undefined;await 0;
    const value=method(input);return [value.hour,value.offset,value.calendarId,Object.getPrototypeOf(value)===prototype]`;
  const expected={ok:true,returnValue:[hour,offset,"gregory",true]},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["invalid-zone","throw-zone","throw-time","null-time"])("keeps abrupt completion order for %s",async kind=>{
  const source=`const log=[],receiver=new Temporal.PlainDate(2026,1,1);try{receiver.toZonedDateTime({
    get timeZone(){log.push("zone");mark();${kind==="throw-zone"?'throw new SyntaxError("zone")':`return ${kind==="invalid-zone"?'"invalid/zone"':'"UTC"'}`}},
    get plainTime(){log.push("time");${kind==="throw-time"?'throw new SyntaxError("time")':'return null'}}
    })}catch(error){return [error.name,log]}`;
  const expected={ok:true,returnValue:[kind==="invalid-zone"?"RangeError":kind==="null-time"?"TypeError":"SyntaxError",
    kind==="invalid-zone"||kind==="throw-zone"?["zone"]:["zone","time"]]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await entered.promise;
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated zone getter")},"re-issue")}})).toMatchObject(expected);
});

it("resumes expanded time-zone admission before reading plainTime",async()=>{
  const source=`let calls=0;const value=new Temporal.PlainDate(2026,1,1).toZonedDateTime({get timeZone(){calls++;return "+01"},get plainTime(){calls++;return undefined}});return [value.timeZoneId,calls]`;
  const task=run(source,{budget:new Budget({stringLength:5})});await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject({ok:true,returnValue:["+01:00",2]});
});

it("resumes nested time readers without repeating getters",async()=>{
  const source=`let calls=0;const zone=new Temporal.ZonedDateTime(0n,"UTC");Object.defineProperty(zone,"timeZone",{get(){calls++;mark();return undefined}});
    Object.defineProperty(zone,"plainTime",{get(){throw new Error("Unexpected plainTime")}});
    const value=new Temporal.PlainDate(2026,1,1).toZonedDateTime(zone);
    const other=new Temporal.PlainDate(2026,1,1).toZonedDateTime({timeZone:"UTC",get plainTime(){return Temporal.PlainTime.from({get hour(){calls++;return 3}})}});
    return [value.hour,other.hour,calls]`;
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await entered.promise;
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:[0,3,2]});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated zone hook")},"re-issue")}})).toMatchObject({ok:true,returnValue:[0,3,2]});
});

it("validates saved zone parsing positions",async()=>{
  const source=`const value=new Temporal.PlainDate(2026,1,1);await 0;return value.toZonedDateTime("Asia/Tokyo").timeZoneId`;
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),frame:any;
  expect(await initial).toMatchObject({ok:true,returnValue:"Asia/Tokyo"});
  for(let slice=0;slice<40;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    frame=Object.values(snapshot.heap).find((node:any)=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDate.toZonedDateTime");
    if(frame)break;
  }
  expect(frame).toBeDefined();
  for(const change of ["phase","cursor","source","result","timeZone"]){
    const invalid=structuredClone(snapshot),state=invalid.heap[frame.state.id].entries;
    if(change==="phase")state.phase="skip";
    if(change==="cursor")state.cursor=100;
    if(change==="source")state.source=123;
    if(change==="result")state.result="created";
    if(change==="timeZone")state.timeZone="premature";
    await expect(run(source,{snapshot:invalid}),change).rejects.toThrow();
  }
});
