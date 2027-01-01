import {expect,it,vi} from "vitest";
import {Budget,dump,run} from "./index.js";
import {restore} from "./restore.js";

it.each(["add","subtract"].flatMap(method=>["days","hours"].map(unit=>({method,unit}))))(
  "retains ZonedDateTime.$method $unit across a daylight-saving transition",async({method,unit})=>{
  const source=`const base=Temporal.ZonedDateTime.from('2024-03-10T12:00[America/New_York]'),input={get ${unit}(){delete input.${unit};mark();return ${unit==="days"?1:24}}};
    const value=base.${method}(input);return [value.day,value.hour,Number(value.epochNanoseconds-base.epochNanoseconds)/3600000000000,value.timeZoneId,value.calendarId];`;
  const expected={ok:true,returnValue:[method==="add"?11:9,method==="subtract"&&unit==="hours"?11:12,method==="add"?24:unit==="days"?-23:-24,"America/New_York","iso8601"]};
  const entered=Promise.withResolvers<void>(),initial=run(source,{bindings:{mark:()=>entered.resolve()}});await entered.promise;
  try{
    await initial.pause();const snapshot=JSON.parse(await dump(initial));
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated duration read")}}})).toMatchObject(expected);
  }finally{initial.resume();expect(await initial).toMatchObject(expected);}
});

it.each(["add","subtract"])("retains ZonedDateTime.%s duration and overflow conversions",async method=>{
  const source=`effect();const input={get hours(){delete input.hours;mark(1);return {valueOf(){mark(2);return 25}}}},options={get overflow(){delete options.overflow;mark(3);return {toString(){mark(4);return 'constrain'}}}};
    const result=Temporal.ZonedDateTime.from('2024-01-15T12:00[America/New_York]').${method}(input,options);return [result.day,result.hour,Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype];`;
  const expected={ok:true,returnValue:[method==="add"?16:14,method==="add"?13:11,true]},effect=vi.fn();let snapshot;
  for(const stop of [1,2,3,4]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{effect,mark:(index:number)=>{
      if(index<stop)throw new Error("Repeated input");if(index===stop)entered.resolve();
    }}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Finished before checkpoint")})]);
    try{
      await task.pause();snapshot=JSON.parse(await dump(task));
      for(const change of ["phase","index","duration","result"]){
        const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
        const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation===`Temporal.ZonedDateTime.${method}`),state=heap[frame.state.id].entries;
        if(change==="phase")state.phase="invalid";
        if(change==="index")heap[state.input.id].entries.index=-1;
        if(change==="duration")state.duration="invalid";
        if(change==="result")state.result="invalid";
        expect(()=>restore(invalid,{source}),change).toThrow();
      }
    }finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  expect(await run(source,{snapshot,bindings:{effect,mark:()=>{throw new Error("Repeated input")}}})).toMatchObject(expected);
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["add","subtract"].flatMap(method=>["string","fields"].map(kind=>({method,kind}))))(
  "retains ZonedDateTime.$method $kind input and result through tiny budgets",async({method,kind})=>{
  const source=`effect();const receiver=Temporal.ZonedDateTime.from('2024-01-15T12:00[America/New_York]'),input=${kind==="string"?"'PT25H'":"{hours:25}"};await 0;
    const result=receiver.${method}(input);return [result.day,result.hour,Object.getPrototypeOf(result)===Temporal.ZonedDateTime.prototype];`;
  const expected={ok:true,returnValue:[method==="add"?16:14,method==="add"?13:11,true]},effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:2})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);expect(effect).toHaveBeenCalledOnce();
});

it.each(["add","subtract"].flatMap(method=>["constrain","reject","abrupt"].map(kind=>({method,kind}))))(
  "retains ZonedDateTime.$method $kind month overflow",async({method,kind})=>{
  const source=`const reason={};try {const result=Temporal.ZonedDateTime.from('2024-${method==="add"?'01':'03'}-31T12:00[America/New_York]').${method}({months:1},{get overflow(){mark();
    ${kind==="abrupt"?"throw reason":`return '${kind}'`}}});return [result.month,result.day,result.hour]}catch(error){return error===reason?'same':error.name}`;
  const expected={ok:true,returnValue:kind==="abrupt"?"same":kind==="reject"?"RangeError":[2,29,12]},entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{mark:()=>entered.resolve()}});await entered.promise;
  try{
    await initial.pause();const snapshot=JSON.parse(await dump(initial));
    expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated conversion")}}})).toMatchObject(expected);
  }finally{initial.resume();expect(await initial).toMatchObject(expected);}
});

it.each(["add","subtract"])("retains ZonedDateTime.%s overflow conversion across repeated string failures",async method=>{
  const source=`const receiver=Temporal.ZonedDateTime.from('2024-01-15T00:00[America/New_York]'),word='constrain';await 0;return receiver.${method}({hours:1},{overflow:{toString(){effect();return word}}}).hour;`;
  const initial=run(source,{bindings:{effect:()=>{}}}),effect=vi.fn();let snapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:method==="add"?1:23});expect(effect).toHaveBeenCalledOnce();
});
