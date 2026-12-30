import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it.each(["compare", "equals"])("retains PlainTime %s conversion hooks across checkpoints", async method => {
  const source = `const log=[],input={get hour(){log.push(1);mark(1);return {valueOf(){log.push(2);mark(2);return 1}}}};
    const result=${method === "compare" ? "Temporal.PlainTime.compare(input,{get hour(){log.push(3);mark(3);return 2}})" : "new Temporal.PlainTime(1).equals(input)"};
    return [result,log]`;
  const stops = method === "compare" ? [1,2,3] : [1,2];
  const expected = {ok:true,returnValue:[method === "compare" ? -1 : true,stops]};
  let snapshot;
  for (const stop of stops) {
    const entered = Promise.withResolvers<void>();
    const task = run(source, {snapshot, bindings:{mark:declareHostOperation((n:number) => {
      if(n < stop) throw new Error("Repeated time comparison hook");
      if(n === stop) entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(() => {throw new Error("Completed before conversion hook");})]);
    try {await task.pause(); snapshot=JSON.parse(await dump(task)); expect(snapshot.execution).toBeDefined();}
    finally {task.resume(); expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(() => {throw new Error("Repeated completed hook");},"re-issue")}}))
      .toMatchObject(expected);
});

it.each(["compare", "equals"])("advances PlainTime %s through one-step string parsing", async method => {
  const source = `const receiver=new Temporal.PlainTime(1,2,3,4,5,6);await 0;return ${method === "compare"
    ? "Temporal.PlainTime.compare('T01:02:03.004005006','02:00')"
    : "receiver.equals('T01:02:03.004005006')"}`;
  const expected = {ok:true,returnValue:method === "compare" ? -1 : true};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try {result=await task;break;} catch(error) {expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it("converts an aliased PlainTime comparison input once per argument", async () => {
  const source=`let calls=0;const input={get hour(){calls++;mark(calls);return calls}};
    return [Temporal.PlainTime.compare(input,input),calls]`;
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

it.each(["first", "second", "equals"])("preserves abrupt %s time conversion", async position => {
  const source=`const reason={},log=[];const input={get hour(){log.push('input');mark();throw reason}};
    try{${position==="equals"?"new Temporal.PlainTime(1).equals(input)":position==="first"
      ? "Temporal.PlainTime.compare(input,{get hour(){log.push('unexpected');return 2}})"
      : "Temporal.PlainTime.compare({get hour(){log.push('first');return 1}},input)"}}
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
  const source=`let calls=0;const value=Temporal.PlainTime.compare({get hour(){calls++;
    return new Temporal.PlainTime(1).equals({get hour(){calls++;mark();return 1}})?1:0}},'02:00');return [value,calls]`;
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
])("resumes an indirect time comparison: %s", async expression => {
  const source=`let calls=0;const method=Temporal.PlainTime.compare,first={get hour(){calls++;return 1}},
    second={get hour(){calls++;mark();return 2}};return [${expression},calls]`;
  const entered=Promise.withResolvers<void>();const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before second input")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:[-1,2]});}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated second input")},"re-issue")}}))
    .toMatchObject({ok:true,returnValue:[-1,2]});
});

it("validates completed and active PlainTime comparison inputs", async () => {
  const source=`return Temporal.PlainTime.compare('01:00',{hour:{valueOf(){mark();return 2}}})`;
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before input conversion")})]);
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect(await task).toMatchObject({ok:true,returnValue:-1});}
  for(const change of ["phase","missing first","first range","first field","input phase","cursor","result"]) {
    const invalid=structuredClone(snapshot),heap=invalid.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame"&&node.operation==="Temporal.PlainTime.compare")!;
    const state=heap[frame.state.id].entries,input=heap[state.input.id].entries;
    if(change==="phase")state.phase="third";
    if(change==="missing first")delete state.first;
    if(change==="first range")heap[state.first.id].entries.hour=24;
    if(change==="first field")delete heap[state.first.id].entries.minute;
    if(change==="input phase")input.phase="done";
    if(change==="cursor")input.cursor=-1;
    if(change==="result")input.result=-1;
    await expect(run(source,{snapshot:invalid,bindings}),change).rejects.toMatchObject({name:"SnapshotValidationError"});
  }
});
