import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"largestUnit getter",options:`{get largestUnit(){delete options.largestUnit;mark();return 'hour'},smallestUnit:'hour'}`,expected:2},
  {name:"smallestUnit conversion",options:`{smallestUnit:{toString(){delete options.smallestUnit.toString;mark();return 'hour'}}}`,expected:2},
  {name:"increment conversion",options:`{smallestUnit:'hour',roundingIncrement:{valueOf(){delete options.roundingIncrement.valueOf;mark();return 2}}}`,expected:2},
  {name:"roundingMode getter",options:`{smallestUnit:'hour',get roundingMode(){delete options.roundingMode;mark();return 'floor'}}`,expected:1},
  {name:"relativeTo field",options:`{smallestUnit:'hour',relativeTo:{year:2024,month:3,get day(){delete options.relativeTo.day;mark();return 10},timeZone:'America/New_York'}}`,expected:2},
  {name:"completed relativeTo",options:`{relativeTo:{year:2024,month:3,day:10,timeZone:'America/New_York'},get smallestUnit(){delete options.relativeTo.year;mark();return 'hour'}}`,expected:2}
])("retains Duration.round $name",async({options,expected})=>{
  const source=`effect();const options=${options};return Temporal.Duration.from({minutes:90}).round(options).hours;`,effect=vi.fn(),entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try{
    await entered.promise;await initial.pause();const snapshot=JSON.parse(await dump(initial));
    const heap=snapshot.heap as Record<string,any>,frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.Duration.round");
    for(const [key,value] of [["phase","invalid"],["index",-1]]){
      const invalid=structuredClone(snapshot);(invalid.heap as Record<string,any>)[frame.state.id].entries[key]=value;
      expect(()=>restore(invalid,{source})).toThrow();
    }
    const invalid=structuredClone(snapshot),nodes=invalid.heap as Record<string,any>;
    nodes[nodes[frame.state.id].entries.normalized.id].entries.roundingIncrement=0;
    expect(()=>restore(invalid,{source})).toThrow();
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject({ok:true,returnValue:expected});expect(mark).not.toHaveBeenCalled();
    }
    expect(effect).toHaveBeenCalledOnce();
  }finally{initial.resume();expect(await initial).toMatchObject({ok:true,returnValue:expected});}
});

it("retains Duration.round input and result across one-step budgets",async()=>{
  const source=`effect();const duration=Temporal.Duration.from({hours:23});await 0;const result=duration.round({relativeTo:'2024-01-01',smallestUnit:'day'});return [result.days,result.hours,Object.getPrototypeOf(result)===Temporal.Duration.prototype];`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;await initial;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:[1,0,true]});expect(effect).toHaveBeenCalledOnce();
});

it("retains rounding option conversion across repeated string failures",async()=>{
  const source=`const name='hours',duration=Temporal.Duration.from({minutes:90}),value={toString(){effect();return name}};await 0;return duration.round({smallestUnit:value}).hours;`;
  const initial=run(source,{bindings:{effect:()=>{}}}),effect=vi.fn();let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:2});expect(effect).toHaveBeenCalledOnce();
});
