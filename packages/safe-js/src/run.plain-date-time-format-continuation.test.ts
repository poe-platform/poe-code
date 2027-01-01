import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run} from "./index.js";

it("retains PlainDateTime formatting option hooks across checkpoints",async()=>{
  const source=`const log=[],text=new Temporal.PlainDateTime(2026,1,1,1,2,3,500).toString({
    get calendarName(){log.push(1);mark(1);return {toString(){log.push(2);mark(2);return "always"}}},
    get fractionalSecondDigits(){log.push(3);mark(3);return {toString(){log.push(4);mark(4);return "auto"}}},
    get roundingMode(){log.push(5);mark(5);return {toString(){log.push(6);mark(6);return "floor"}}},
    get smallestUnit(){log.push(7);mark(7);return {toString(){log.push(8);mark(8);return "seconds"}}}});return [text,log]`;
  const expected={ok:true,returnValue:["2026-01-01T01:02:03[u-ca=iso8601]",[1,2,3,4,5,6,7,8]]};let snapshot;
  for(const stop of [1,2,3,4,5,6,7,8]){
    const entered=Promise.withResolvers<void>(),task=run(source,{snapshot,bindings:{mark:declareHostOperation((n:number)=>{
      if(n<stop)throw new Error("Repeated formatting hook");if(n===stop)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before formatting hook")})]);
    try{await task.pause();snapshot=JSON.parse(await dump(task));expect(snapshot.execution).toBeDefined();}
    finally{task.resume();expect(await task).toMatchObject(expected);}
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated formatting hook")},"re-issue")}}))
    .toMatchObject(expected);
});

it("advances formatting options through tiny slices",async()=>{
  const source=`const receiver=new Temporal.PlainDateTime(2026,1,1,1,2,3,500);let calls=0;await 0;
    const text=receiver.toString({get smallestUnit(){calls++;return {toString(){calls++;return "second"}}}});return [text,calls]`;
  const expected={ok:true,returnValue:["2026-01-01T01:02:03",2]};
  const initial=run(source);let snapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each(["toString","toJSON"])("retains %s output across string admission recovery",async method=>{
  const source=`const value=new Temporal.PlainDateTime(2026,1,1,1,2,3,4,5,6);await 0;return value.${method}()`;
  const expected={ok:true,returnValue:"2026-01-01T01:02:03.004005006"};
  const task=run(source,{budget:new Budget({stringLength:24})});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  let snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  for(let cycle=0;cycle<2;cycle++){
    const resumed=run(source,{snapshot,budget:new Budget({stringLength:24})});
    await expect(resumed).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(resumed,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot,budget:new Budget({stringLength:64})})).toMatchObject(expected);
});

it.each(["abrupt","numeric-object","invalid-digits","invalid-mode","invalid-unit","category-unit"])("preserves %s formatting errors and read order",async variant=>{
  const source=`const reason={},log=[];let result;try{new Temporal.PlainDateTime(2026,1,1,0).toString({
    get fractionalSecondDigits(){log.push(1);mark();${variant==="abrupt"?'throw reason':variant==="numeric-object"?'return {toString(){return 3}}':`return ${variant==="invalid-digits"?'10':'"auto"'}`}},
    get roundingMode(){log.push(2);return ${JSON.stringify(variant==="invalid-mode"?'bad':'trunc')}},
    get smallestUnit(){log.push(3);return ${JSON.stringify(variant==="invalid-unit"?'unknown':variant==="category-unit"?'hour':'second')}}})}
    catch(error){result=error===reason?"same":error.name}return [result,log]`;
  const expected={ok:true,returnValue:[variant==="abrupt"?"same":"RangeError",
    ["abrupt","numeric-object","invalid-digits"].includes(variant)?[1]:variant==="invalid-mode"?[1,2]:[1,2,3]]};
  const entered=Promise.withResolvers<void>(),task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before formatting getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated formatting getter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains nested formatting readers across restore",async()=>{
  const source=`let calls=0;const text=new Temporal.PlainDateTime(2026,1,1,0,0,0,0,0,1).toString({get fractionalSecondDigits(){calls++;
    const nested=new Temporal.PlainDateTime(2026,1,1,0).toString({get smallestUnit(){calls++;mark();return "second"}});
    return nested.length?0:1}});return [text,calls]`;
  const expected={ok:true,returnValue:["2026-01-01T00:00:00",2]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before nested formatter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated nested formatter")},"re-issue")}}))
    .toMatchObject(expected);
});

it("retains negative-zero fractional digits across a later option checkpoint",async()=>{
  const source=`let calls=0;const text=new Temporal.PlainDateTime(2026,1,1,1,2,3,500).toString({fractionalSecondDigits:-0,
    get roundingMode(){calls++;mark();return "trunc"}});return [text,calls]`;
  const expected={ok:true,returnValue:["2026-01-01T01:02:03",1]},entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before later option")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated later option")},"re-issue")}}))
    .toMatchObject(expected);
});

it("validates saved PlainDateTime formatting progress", async () => {
  const source = `return new Temporal.PlainDateTime(2026,1,1,1,2,3).toString({fractionalSecondDigits:3,roundingMode:'floor',
    smallestUnit:{toString(){mark();return 'second'}}})`;
  const entered = Promise.withResolvers<void>();
  const bindings = {mark: declareHostOperation(() => entered.resolve(), "re-issue")};
  const task = run(source, {bindings});
  let snapshot;
  await Promise.race([entered.promise, task.then(() => {throw new Error("Completed before conversion");})]);
  try {await task.pause(); snapshot = JSON.parse(await dump(task));}
  finally {task.resume(); expect(await task).toMatchObject({ok:true,returnValue:"2026-01-01T01:02:03"});}
  for (const change of ["phase", "index", "calendar", "digits", "mode", "missing field", "missing conversion", "cursor", "result"]) {
    const invalid = structuredClone(snapshot), heap = invalid.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Temporal.PlainDateTime.toString")!;
    const state = heap[frame.state.id].entries, field = heap[state.field.id].entries;
    if (change === "phase") state.phase = "skip-options";
    if (change === "index") state.index = 5;
    if (change === "calendar") heap[state.normalized.id].entries.calendarName = "bad";
    if (change === "digits") heap[state.normalized.id].entries.fractionalSecondDigits = 10;
    if (change === "mode") heap[state.normalized.id].entries.roundingMode = "bad";
    if (change === "missing field") delete state.field;
    if (change === "missing conversion") delete field.conversion;
    if (change === "cursor") field.cursor = -1;
    if (change === "result") state.result = "already-formatted";
    await expect(run(source, {snapshot: invalid, bindings}), change).rejects.toThrow();
  }
});

it("does not repeat formatting hooks after output admission fails", async () => {
  const source = `return new Temporal.PlainDateTime(2026,1,1,1,2,3,4,5,6).toString({get smallestUnit(){mark();return 'nanosecond'}})`;
  let calls = 0;
  const bindings = {mark: declareHostOperation(() => {calls++;}, "re-issue")};
  const task = run(source, {budget: new Budget({stringLength:24}), bindings});
  await expect(task).rejects.toMatchObject({budget:"stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings, budget:new Budget({stringLength:64})}))
      .toMatchObject({ok:true,returnValue:"2026-01-01T01:02:03.004005006"});
  expect(calls).toBe(1);
});

it.each(["calendarName","roundingMode","smallestUnit"])("retains %s coercion through repeated string failures",async key=>{
  const source=`let calls=0;try{new Temporal.PlainDateTime(2026,1,1).toString({
    ["${key}"]:{toString(){calls++;return 10n**100n}}})}catch(error){return [error.name,calls]}`;
  let snapshot;
  for(let cycle=0;cycle<3;cycle++){
    const task=run(source,{snapshot,budget:new Budget({stringLength:64})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
  }
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:["RangeError",1]});
});

it("retains calendar-aware rollover formatting through recovery",async()=>{
  const source=`let calls=0;const receiver=new Temporal.PlainDateTime(2024,12,31,23,59,59,999,0,0,"gregory");
    const result=Reflect.apply(receiver.toString,receiver,[{calendarName:"critical",roundingMode:"ceil",
      get smallestUnit(){calls++;mark();return "second"}}]);return [result,calls]`;
  const expected={ok:true,returnValue:["2025-01-01T00:00:00[!u-ca=gregory]",1]};
  const entered=Promise.withResolvers<void>(),bindings={mark:declareHostOperation(()=>entered.resolve(),"re-issue")};
  const task=run(source,{bindings});let snapshot;
  await Promise.race([entered.promise,task.then(()=>{throw new Error("Completed before unit getter")})]);
  try{await task.pause();snapshot=JSON.parse(await dump(task));}
  finally{task.resume();expect(await task).toMatchObject(expected);}
  expect(await run(source,{snapshot,bindings:{mark:declareHostOperation(()=>{throw new Error("Repeated unit getter")},"re-issue")}})).toMatchObject(expected);
});
