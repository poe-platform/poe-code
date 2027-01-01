import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"completed relativeTo",body:`const bag={year:2024,month:3,day:10,timeZone:'America/New_York'},options={relativeTo:bag,get unit(){delete bag.year;mark();return 'hour'}};return Temporal.Duration.from({days:1}).total(options);`,expected:23},
  {name:"unit getter",body:`const opts={get unit(){delete opts.unit;mark();return 'minute'}};return Temporal.Duration.from({hours:1}).total(opts);`,expected:60},
  {name:"unit conversion",body:`const value={toString(){delete value.toString;mark();return 'minute'}};return Temporal.Duration.from({hours:1}).total({unit:value});`,expected:60},
  {name:"relativeTo getter",body:`const opts={get relativeTo(){delete opts.relativeTo;mark();return '2024-01-01'},unit:'hour'};return Temporal.Duration.from({days:1}).total(opts);`,expected:24},
  {name:"relativeTo field",body:`const bag={year:2024,month:1,get day(){delete bag.day;mark();return 1}};return Temporal.Duration.from({days:1}).total({relativeTo:bag,unit:'hour'});`,expected:24},
  {name:"relativeTo conversion",body:`const day={valueOf(){delete day.valueOf;mark();return 1}};return Temporal.Duration.from({days:1}).total({relativeTo:{year:2024,month:1,day},unit:'hour'});`,expected:24},
  {name:"calendar getter",body:`const bag={get calendar(){delete bag.calendar;mark();return 'iso8601'},year:2024,month:1,day:1};return Temporal.Duration.from({days:1}).total({relativeTo:bag,unit:'hour'});`,expected:24}
])("retains Duration.total $name",async({name,body,expected})=>{
  const source=`effect();${body}`,effect=vi.fn(),entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try{
    await entered.promise;await initial.pause();const snapshot=JSON.parse(await dump(initial));
    const heap=snapshot.heap as Record<string,any>,frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.Duration.total");
    const invalid=structuredClone(snapshot);(invalid.heap as Record<string,any>)[frame.state.id].entries.phase="invalid";
    expect(()=>restore(invalid,{source})).toThrow();
    if(name==="completed relativeTo"){
      const missing=structuredClone(snapshot),nodes=missing.heap as Record<string,any>;
      delete nodes[nodes[frame.state.id].entries.input.id].entries.result;
      expect(()=>restore(missing,{source})).toThrow();
    }
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
    expect(effect).toHaveBeenCalledOnce();
  }finally{initial.resume();expect(await initial).toMatchObject({ok:true,returnValue:expected});}
});

it.each([
  {relative:`'2024-03-10T00:00[America/New_York]'`,expected:23},
  {relative:`{year:2024,monthCode:'M03',day:10,timeZone:'America/New_York'}`,expected:23},
  {relative:`{year:2024,month:3,day:10,calendar:'iso8601'}`,expected:24}
])("retains Duration.total relativeTo $relative across one-step budgets",async({relative,expected})=>{
  const source=`effect();const duration=Temporal.Duration.from({days:1});await 0;return duration.total({relativeTo:${relative},unit:'hour'});`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;await initial;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});expect(effect).toHaveBeenCalledOnce();
});

it("retains unit conversion across repeated string admission failures",async()=>{
  const source=`const name='hours',duration=Temporal.Duration.from({days:1}),unit={toString(){effect();return name}};await 0;return duration.total({unit});`;
  const initial=run(source,{bindings:{effect:()=>{}}}),effect=vi.fn();let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.Duration.total");
    const state=heap[frame.state.id].entries,field=heap[state.field.id].entries;
    field.phase="done";field.current=frame.state;
    expect(()=>restore(invalid,{source})).toThrow();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:24});expect(effect).toHaveBeenCalledOnce();
});
