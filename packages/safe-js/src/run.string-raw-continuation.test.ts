import {expect,it,vi} from "vitest";
import {Budget,createRealm,declareHostOperation,dump,run} from "./index.js";
import {restore} from "./restore.js";
import {SnapshotValidationError} from "./snapshot/validation.js";

it("resumes String.raw through successive property reads and conversions",async()=>{
  const source=`const log=[];function hit(n){log.push(n);mark(n)}return [String.raw({
    get raw(){hit(1);return {get length(){hit(2);return {valueOf(){hit(3);return 2}}},
      get 0(){hit(4);return {toString(){hit(5);return "a"}}},get 1(){hit(7);return "b"}}}
    },{toString(){hit(6);return "X"}}),log]`;
  const expected={ok:true,returnValue:["aXb",[1,2,3,4,5,6,7]]};
  let snapshot;
  for(let stop=1;stop<=7;stop++){
    const entered=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated String.raw hook");
      if(n===stop)entered.resolve();
    },"re-issue")}});
    await entered.promise;
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{
    throw new Error("Repeated String.raw hook");
  },"re-issue")}})).toMatchObject(expected);
});

it("advances String.raw through small budget slices",async()=>{
  const source=`let calls=0;await 0;return [String.raw({raw:{length:3,0:"A",1:{toString(){calls++;return "B"}},2:"C"}},"-","+"),calls]`;
  const expected={ok:true,returnValue:["A-B+C",1]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  }
  expect(result).toMatchObject(expected);
});

it.each(["literal","substitution"])("preserves String.raw %s at output admission",async kind=>{
  const source=kind==="literal"?`return String.raw({raw:["a".repeat(64),{toString(){mark();return "B"}}]})`
    :`return String.raw({raw:["a".repeat(64),"c"]},{toString(){mark();return "B"}})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark}}))
    .toMatchObject({ok:true,returnValue:"a".repeat(64)+"B"+(kind==="substitution"?"c":"")});
  expect(mark).toHaveBeenCalledOnce();
  for(const change of ["part","index","length","substitution","phase"]){
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="String.raw");
    const state=heap[frame.state.id].entries;
    if(change==="part")state.part=12;
    if(change==="index")state.index=state.length;
    if(change==="length")state.length=-1;
    if(change==="substitution"){state.substitution=true;state.index=state.length-1;}
    if(change==="phase")state.phase="string";
    expect(()=>restore(invalid,{source,bindings:{mark}}),change).toThrow(SnapshotValidationError);
  }
});

it("retains a String.raw primitive when its string admission fails",async()=>{
  const source=`return String.raw({raw:[{toString(){mark();return 123456789012345678901234567890123456789012345678901234567890123456789n}}]})`;
  const mark=vi.fn();const task=run(source,{bindings:{mark},budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source,{snapshot,bindings:{mark}})).toMatchObject({ok:true,returnValue:"123456789012345678901234567890123456789012345678901234567890123456789"});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([
  {expression:`String.raw({get raw(){mark();return "ab"}},undefined)`,expected:"aundefinedb"},
  {expression:`String.raw({get raw(){mark();return "abc"}},"X")`,expected:"aXbc"},
  {expression:`String.raw({get raw(){mark();return {length:0,get 0(){throw 1}}}},{toString(){throw 2}})`,expected:""},
  {expression:`String.raw({raw:{length:{valueOf(){mark();return -1}},get 0(){throw 1}}})`,expected:""},
  {expression:`String.raw({raw:{length:{valueOf(){mark();return 1n}}}})`,expected:"TypeError"},
  {expression:`String.raw({raw:[{toString(){mark();return Symbol()}}]})`,expected:"TypeError"},
  {expression:`String.raw({raw:["a","b"]},{toString(){mark();throw failure}})`,expected:true},
  {expression:`String.raw({raw:["a","b"]},{toString(){mark();return String.raw({raw:["X","Y"]},"-")}})`,expected:"aX-Yb"},
])("preserves String.raw completion for $expression",async({expression,expected})=>{
  const source=`const failure={};try{return ${expression}}catch(e){return e===failure?true:e.name}`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:expected});}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:expected});
});

it("retains String.raw proxy trap lookup across restore",async()=>{
  const source=`const log=[];const raw=new Proxy({length:2,0:"a",1:"b"},{get get(){log.push("trap");mark();return (t,k)=>{log.push(k);return t[k]}}});
    return [String.raw({raw},"X"),log]`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot;
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject({ok:true,returnValue:["aXb",["trap","length","trap","0","trap","1"]]});}
  const mark=vi.fn();
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(mark,"re-issue")}}))
    .toMatchObject({ok:true,returnValue:["aXb",["trap","length","trap","0","trap","1"]]});
  expect(mark).toHaveBeenCalledTimes(2);
});

it("restores an aliased String.raw in a persistent realm",async()=>{
  const realm=createRealm({budget:new Budget({maxSteps:60})});let snapshot;
  try{
    await expect(realm.evaluate(`globalThis.calls=0;const original=String.raw;String.raw=()=>"changed";
      globalThis.result=original({raw:["A",{toString(){calls++;for(let i=0;i<30;i++){}return "B"}}]},"-");`))
      .rejects.toMatchObject({budget:"steps"});
    snapshot=JSON.parse(await dump(realm,{onFailure:"checkpoint"}));
  }finally{await realm.close();}
  for(let cycle=0;cycle<2;cycle++){
    const restored=createRealm({snapshot});
    try{expect(await restored.evaluate(`return [calls,result,String.raw()];`)).toMatchObject({ok:true,returnValue:[1,"A-B","changed"]});}
    finally{await restored.close();}
  }
});
