import {expect,it,vi} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([false, true])("retains named property reads and rest traps across small execution slices (extension=%s)", async extension => {
  const source = `let log='';const symbol=Symbol('excluded'),shared={};
    function source(){log+='s';return new Proxy({[symbol]:0,get a(){log+='g';return shared;}},{
      ownKeys(t){log+='k';return Reflect.ownKeys(t);},getOwnPropertyDescriptor(t,k){log+='d';return Reflect.getOwnPropertyDescriptor(t,k);},
      get(t,k,r){log+='v';return Reflect.get(t,k,r);}});}
    const {[symbol]:skip,...rest}=source();return {log,alias:rest.a===shared,excluded:!Object.hasOwn(rest,symbol)};`;
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 160; slice++) {
    const execution = run(source, {snapshot, extensions: extension ? [] : undefined, budget: new Budget({maxSteps: 3})});
    try {result = await execution;break;} catch (error) {expect(error).toMatchObject({budget: "steps"});}
    snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: {log: "svkdvg", alias: true, excluded: true}});
});

it.each([false,true])("retains getter work across repeated string admission failures (extension=%s)",async extension=>{
  const source='const input={get x(){mark();return "a".repeat(20);}};const {x}=input;return x.length;';
  const mark=vi.fn();let snapshot:RunSnapshot|undefined;
  for(let cycle=0;cycle<2;cycle++){
    const execution=run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:10})});
    await expect(execution).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();expect(mark).toHaveBeenCalledOnce();
  }
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{snapshot,extensions:extension?[]:undefined,bindings:{mark},budget:new Budget({stringLength:30})}))
      .toMatchObject({ok:true,returnValue:20});
  }
  expect(mark).toHaveBeenCalledOnce();
});

it.each(["declaration","assignment","parameter","loop","catch","nested"])("retains a named getter in a %s",async mode=>{
  const operations:Record<string,string>={
    declaration:"const {[key()]:x}=input;destination.x=x;",
    assignment:"({[key()]:address().x}=input);",
    parameter:"function consume({[key()]:x}){destination.x=x;}consume(input);",
    loop:"for(const {[key()]:x} of [input])destination.x=x;",
    catch:"try{throw input;}catch({[key()]:x}){destination.x=x;}",
    nested:"const {outer:{[key()]:x}}={outer:input};destination.x=x;"
  };
  const source=`let log='';const shared={},symbol=Symbol('x'),destination={};
    function key(){log+='k';prepared();return symbol;}
    function address(){log+='r';prepared();return destination;}
    const input={get [symbol](){log+='g';mark();return shared;}};${operations[mode]}
    return {log,alias:destination.x===shared};`;
  const expected={ok:true,returnValue:{log:mode==="assignment"?"krg":"kg",alias:true}};
  const entered=Promise.withResolvers<void>();
  let prepared=0;
  const execution=run(source,{bindings:{prepared:()=>{prepared++;},mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,execution.then(()=>{throw new Error("Missing getter checkpoint");})]);
  let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++){
    expect(await run(source,{snapshot,bindings:{
      prepared:()=>{throw new Error("Repeated prepared reference");},
      mark:()=>{throw new Error("Repeated getter");}
    }})).toMatchObject(expected);
  }
  expect(prepared).toBe(mode==="assignment"?2:1);
});

it("preserves thrown getter identity without evaluating the default or rest",async()=>{
  const source=`const reason={},input={get x(){mark();throw reason;},get y(){unexpected();}};
    try{const {x=unexpected(),...rest}=input;}catch(e){return e===reason;}`;
  const entered=Promise.withResolvers<void>();const unexpected=vi.fn();
  const execution=run(source,{bindings:{unexpected,mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:true});}
  expect(await run(source,{snapshot,bindings:{unexpected,mark:()=>{throw new Error("Repeated getter");}}}))
    .toMatchObject({ok:true,returnValue:true});
  expect(unexpected).not.toHaveBeenCalled();
});

it("rejects invalid named property read positions and call ownership",async()=>{
  const {restore}=await import("./restore.js");
  const source="const input={get x(){mark();return 1;}};const {x,...rest}=input;return x;";
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:1});}
  for(const mutation of ["phase","index","rest","property","call frame","AST position"]){
    const wire=structuredClone(snapshot);
    const owner=Object.values(wire.heap!).find((node:any)=>Object.values(node.expressionStates??{}).some((entry:any)=>entry.kind==="object-pattern"&&entry.call!==undefined)) as any;
    const progress=Object.values(owner.expressionStates).find((entry:any)=>entry.kind==="object-pattern") as any;
    if(mutation==="phase")progress.phase="binding";
    else if(mutation==="index")progress.index=20;
    else if(mutation==="rest")progress.index=1;
    else if(mutation==="property")delete progress.property;
    else if(mutation==="call frame")delete progress.call.frame;
    else owner.yieldNodeId++;
    expect(()=>restore(wire,{source}),mutation).toThrow();
  }
});
