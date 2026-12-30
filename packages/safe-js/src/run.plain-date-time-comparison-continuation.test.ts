import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it.each(["compare","equals"])("retains PlainDateTime %s hooks through checkpoints",async method=>{
  const source=`const log=[],input={year:2026,month:1,day:1,get hour(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 1}}}};
    const result=${method==="compare"?'Temporal.PlainDateTime.compare(input,{year:2026,month:1,day:1,get hour(){log.push(3);mark(3);return 2}})':'new Temporal.PlainDateTime(2026,1,1,1).equals(input)'};return [result,log]`;
  const stops=method==="compare"?[1,2,3]:[1,2],expected={ok:true,returnValue:[method==="compare"?-1:true,stops]};let snapshot;
  for(const stop of stops){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated date-time hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before date-time hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated date-time hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["compare","equals"])("advances PlainDateTime %s through one-step string parsing",async method=>{
  const source=`const value=new Temporal.PlainDateTime(2026,1,1);await 0;return ${method==="compare"?'Temporal.PlainDateTime.compare("2026-01-01T00:00","2026-01-01T01:00")':'value.equals("2026-01-01T00:00")'}`;
  const expected={ok:true,returnValue:method==="compare"?-1:true},initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("converts an aliased PlainDateTime comparison input once per argument", async () => {
  const source=`let calls=0;const input={year:2026,month:1,get day(){calls++;mark(calls);return calls}};
    return [Temporal.PlainDateTime.compare(input,input),calls]`;
  let snapshot;
  for(const stop of [1,2]) {
    const entered=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated aliased input");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before getter")})]);
    try {await task.pause();snapshot=JSON.parse(await dump(task));}
    finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:[-1,2]});}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated alias hook")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[-1,2]});
});

it.each(["first", "second", "equals"])("preserves abrupt %s date conversion", async position => {
  const source=`const reason={},log=[];const input={year:2026,month:1,get day(){log.push('input');mark();throw reason}};
    try{${position==="equals"?"new Temporal.PlainDateTime(2026,1,1).equals(input)":position==="first"
      ? "Temporal.PlainDateTime.compare(input,{year:2026,month:1,get day(){log.push('unexpected');return 2}})"
      : "Temporal.PlainDateTime.compare({year:2026,month:1,get day(){log.push('first');return 1}},input)"}}
    catch(error){return [error===reason,log]}`;
  const expected={ok:true,returnValue:[true,position==="second"?["first","input"]:["input"]]};
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before conversion")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated abrupt conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it("preserves nested comparison input states", async () => {
  const source=`let calls=0;const value=Temporal.PlainDateTime.compare({year:2026,month:1,get day(){calls++;
    return new Temporal.PlainDateTime(2026,1,1).equals({year:2026,month:1,get day(){calls++;mark();return 1}})?1:0}},'2026-01-02');return [value,calls]`;
  const expected={ok:true,returnValue:[-1,2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested conversion")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested conversion")},"re-issue")}}))
    .toMatchObject(expected);
});

it.each([
  'method.bind(null)(first,second)',
  'Reflect.apply(method,null,[first,second])',
  'new Proxy(method,{apply(target,receiver,args){return Reflect.apply(target,receiver,args)}})(first,second)'
])("resumes an indirect date comparison: %s", async expression => {
  const source=`let calls=0;const method=Temporal.PlainDateTime.compare,first={year:2026,month:1,get day(){calls++;return 1}},
    second={year:2026,month:1,get day(){calls++;mark();return 2}};return [${expression},calls]`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before second input")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:[-1,2]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated second input")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[-1,2]});
});

it("validates completed and active PlainDateTime comparison inputs", async () => {
  const source=`return Temporal.PlainDateTime.compare('2026-01-01',{year:2026,month:1,day:{valueOf(){mark();return 2}}})`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before input conversion")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:-1});}
  for(const change of ["phase","missing first","first range","first field","first time","input phase","cursor","result"]) {
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainDateTime.compare")!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="third";
    if(change==="missing first")delete state.first;
    if(change==="first range")heap[state.first.id].entries.isoMonth=13;
    if(change==="first field")delete heap[state.first.id].entries.isoDay;
    if(change==="first time")heap[state.first.id].entries.nanosecond=1000;
    if(change==="input phase")input.phase="done";
    if(change==="cursor")input.cursor=-1;
    if(change==="result")input.result=-1;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});

it.each(["compare","equals"])("preserves %s calendar semantics across checkpoints",async method=>{
  const source=`const first=new Temporal.PlainDateTime(2026,1,1,0,0,0,0,0,0,"iso8601"),second=new Temporal.PlainDateTime(2026,1,1,0,0,0,0,0,0,"gregory");
    Object.defineProperty(second,"day",{get(){throw new Error("Unexpected branded property read")}});
    await 0;return ${method==="compare"?'Temporal.PlainDateTime.compare(first,second)':'first.equals(second)'}`;
  const expected={ok:true,returnValue:method==="compare"?0:false},task=run(source),snapshot=JSON.parse(await dump(task));
  expect(await task).toMatchObject(expected);
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
});

it.each(["compare","equals"])("retains %s calendar and era getters",async method=>{
  const source=`const log=[],input={get calendar(){log.push(1);mark(1);return "gregory"},get day(){log.push(2);mark(2);return 1},
    get era(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "ce"}}},get eraYear(){log.push(5);mark(5);return 2026},month:1};
    return [${method==="compare"?'Temporal.PlainDateTime.compare(input,"2026-01-01")':'new Temporal.PlainDateTime(2026,1,1,0,0,0,0,0,0,"gregory").equals(input)'},log]`;
  const expected={ok:true,returnValue:[method==="compare"?0:true,[1,2,3,4,5]]};let snapshot;
  for(const stop of [1,2,3,4,5]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated calendar hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before calendar field")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated calendar hook")},"re-issue")}})).toMatchObject(expected);
});

it.each(["first","second"])("retains %s era conversion after string admission fails",async position=>{
  const source=`let calls=0;const input={calendar:"gregory",eraYear:2000,month:1,day:1,era:{toString(){calls++;return 10n**100n}}};
    try{Temporal.PlainDateTime.compare(${position==="first"?'input,"2026-01-01"':'"2026-01-01",input'})}
    catch(error){return [error.name,calls]}`;
  const task=run(source,{budget:new Budget({stringLength:64})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",1]});
});
