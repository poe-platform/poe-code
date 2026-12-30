import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["PlainYearMonth","PlainMonthDay"])("retains %s conversions before and after calendar validation",async kind=>{
  const first=kind==="PlainYearMonth"?2000:2,second=kind==="PlainYearMonth"?2:3,reference=kind==="PlainYearMonth"?3:2000;
  const source=`const log=[];const value=new Temporal.${kind}({valueOf(){log.push(1);mark(1);return ${first}}},
    {valueOf(){log.push(2);mark(2);return ${second}}},"iso8601",{valueOf(){log.push(3);mark(3);return ${reference}}});
    return [value.calendarId,value.toString(),log]`;
  const expected={ok:true,returnValue:["iso8601",kind==="PlainYearMonth"?"2000-02":"02-03",[1,2,3]]};let snapshot;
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

it.each(["PlainYearMonth","PlainMonthDay"])("retains %s result during custom prototype lookup",async kind=>{
  const first=kind==="PlainYearMonth"?2000:2,second=kind==="PlainYearMonth"?2:3;
  const source=`const prototype={};let calls=0;const target=new Proxy(function(){},{get(t,key){if(key==="prototype"){mark();return prototype}return Reflect.get(t,key)}});
    const value=Reflect.construct(Temporal.${kind},[{valueOf(){calls++;return ${first}}},${second}],target);
    return [Object.getPrototypeOf(value)===prototype,calls,Temporal.${kind}.prototype.toString.call(value)]`;
  const expected={ok:true,returnValue:[true,1,kind==="PlainYearMonth"?"2000-02":"02-03"]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before prototype lookup")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated prototype lookup")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each(["PlainYearMonth","PlainMonthDay"])("advances %s calendar and reference field through small step slices",async kind=>{
  const first=kind==="PlainYearMonth"?2000:2,second=kind==="PlainYearMonth"?2:3,reference=kind==="PlainYearMonth"?3:2000;
  const source=`let calls=0;await 0;const value=new Temporal.${kind}({valueOf(){calls++;return ${first}}},${second},undefined,
    {valueOf(){calls++;return ${reference}}});return [value.${kind==="PlainYearMonth"?'year':'day'},calls,Object.getPrototypeOf(value)===Temporal.${kind}.prototype]`;
  const expected={ok:true,returnValue:[kind==="PlainYearMonth"?2000:3,2,true]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["PlainYearMonth","PlainMonthDay"])("retains %s normalized calendar at string admission",async kind=>{
  const first=kind==="PlainYearMonth"?2000:2,second=kind==="PlainYearMonth"?2:3;
  const source=`const value=new Temporal.${kind}({valueOf(){mark();return ${first}}},${second});return value.calendarId`;
  const mark=vi.fn(),task=run(source,{bindings:{mark},budget:new Budget({stringLength:5})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"iso8601"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["PlainYearMonth","PlainMonthDay"].flatMap(kind=>["early","late","reference","calendar type","calendar name","abrupt reference","nested reference","fraction"].map(variant=>({kind,variant}))))(
  "preserves $kind $variant validation order across recovery",async({kind,variant})=>{
  const first=kind==="PlainYearMonth"?2000:2,second=kind==="PlainYearMonth"?2:3,reference=kind==="PlainYearMonth"?3:2000;
  const stop=["early","calendar type","calendar name"].includes(variant)?1:2;
  const calendar=variant==="calendar type"?'{toString(){throw new Error("Unexpected calendar coercion")}}':variant==="calendar name"?'"not-a-calendar"':'"iso8601"';
  const source=`const reason={},log=[];let result;try{const value=new Temporal.${kind}(
    {valueOf(){log.push(1);mark(1);return ${variant==="early"?'Infinity':variant==="late" && kind==="PlainMonthDay"?13:variant==="fraction"?first+0.9:first}}},
    ${variant==="late" && kind==="PlainYearMonth"?13:variant==="fraction"?second+0.9:second},${calendar},{valueOf(){log.push(2);
      ${variant==="nested reference"?`return new Temporal.${kind}({valueOf(){mark(2);return ${first}}},${second}).${kind==="PlainYearMonth"?'month':'day'}`:
        'mark(2);'+(variant==="abrupt reference"?'throw reason':`return ${variant==="reference"?'Infinity':variant==="fraction"?reference+0.9:reference}`)}
    }});result=value.calendarId+":"+value.toString()}catch(error){result=error===reason?true:error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt reference"?true:variant==="calendar type"?"TypeError":
    ["early","late","reference","calendar name"].includes(variant)?"RangeError":"iso8601:"+(kind==="PlainYearMonth"?"2000-02":"02-03"),stop===1?[1]:[1,2]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation((n:number)=>{if(n===stop)entered.resolve()},"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before requested conversion")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{if(n<=stop)throw new Error("Repeated constructor hook")},"re-issue")}}))
    .toMatchObject(expected);
});
