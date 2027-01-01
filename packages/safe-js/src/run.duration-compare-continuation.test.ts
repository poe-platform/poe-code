import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each([
  {name:"first getter",one:`{get hours(){delete one.hours;mark();return 1}}`,two:`{minutes:60}`,options:`undefined`},
  {name:"first conversion",one:`{hours:{valueOf(){delete one.hours.valueOf;mark();return 1}}}`,two:`{minutes:60}`,options:`undefined`},
  {name:"second getter",one:`{get hours(){delete one.hours;return 1}}`,two:`{get minutes(){delete two.minutes;mark();return 60}}`,options:`undefined`},
  {name:"second conversion",one:`{get hours(){delete one.hours;return 1}}`,two:`{minutes:{valueOf(){delete two.minutes.valueOf;mark();return 60}}}`,options:`undefined`},
  {name:"relativeTo getter",one:`{get hours(){delete one.hours;return 1}}`,two:`{minutes:60}`,options:`{get relativeTo(){delete options.relativeTo;mark();return '2024-01-01'}}`},
  {name:"relativeTo field",one:`{days:1}`,two:`{hours:23}`,options:`{relativeTo:{year:2024,month:3,get day(){delete options.relativeTo.day;mark();return 10},timeZone:'America/New_York'}}`}
])("retains Duration.compare $name",async({one,two,options})=>{
  const source=`effect();const one=${one},two=${two},options=${options};return Temporal.Duration.compare(one,two,options);`;
  const effect=vi.fn(),entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{effect,mark:()=>entered.resolve()}});
  try{
    await entered.promise;await initial.pause();const snapshot=JSON.parse(await dump(initial));
    const heap=snapshot.heap as Record<string,any>,frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.Duration.compare");
    const invalid=structuredClone(snapshot),nodes=invalid.heap as Record<string,any>,state=nodes[frame.state.id].entries;
    state.phase="invalid";expect(()=>restore(invalid,{source})).toThrow();
    state.phase=heap[frame.state.id].entries.phase;
    if(state.duration!==undefined){
      nodes[state.duration.id].entries.index=-1;expect(()=>restore(invalid,{source})).toThrow();
    }else if(state.phase==="relative"){
      delete state.current;expect(()=>restore(invalid,{source})).toThrow();
    }else{
      delete state.first;expect(()=>restore(invalid,{source})).toThrow();
    }
    for(let cycle=0;cycle<2;cycle++){
      const mark=vi.fn();expect(await run(source,{snapshot,bindings:{effect,mark}})).toMatchObject({ok:true,returnValue:0});expect(mark).not.toHaveBeenCalled();
    }
    expect(effect).toHaveBeenCalledOnce();
  }finally{initial.resume();expect(await initial).toMatchObject({ok:true,returnValue:0});}
});

it("retains both Duration.compare strings and relative input across one-step budgets",async()=>{
  const source=`effect();await 0;return Temporal.Duration.compare('P1D','PT23H',{relativeTo:'2024-03-10[America/New_York]'});`,effect=vi.fn();
  const initial=run(source,{bindings:{effect}});let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;await initial;
  for(let slice=0;slice<150;slice++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:0});expect(effect).toHaveBeenCalledOnce();
});

it("retains completed Duration.compare arguments across repeated string failures",async()=>{
  const source=`const first={get hours(){effect();delete first.hours;return 1}},second='PT60M';await 0;return Temporal.Duration.compare(first,second);`;
  const initial=run(source,{bindings:{effect:()=>{}}}),effect=vi.fn();let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{effect}})).toMatchObject({ok:true,returnValue:0});expect(effect).toHaveBeenCalledOnce();
});
