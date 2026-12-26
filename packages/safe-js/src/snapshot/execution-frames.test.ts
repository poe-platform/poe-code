import {SnapshotNotReadyError} from "./not-ready.js";
import {createBuiltinBindings} from "../interp/globals.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {createExecutionRoot} from "../parse/execution-root.js";
import {assert, expect, it} from "vitest";
import {interpret, Scope, type InterpreterSnapshot} from "../interp/interpreter.js";
import {parseModule} from "../parse/parser.js";
import {Budget} from "../interp/budget.js";
import {HostCallJournal} from "../interp/host-call.js";
import {declareHostOperation, wrapCallerInjectedBindings} from "../interp/host-bridge.js";
import {awaitSandboxValue} from "../interp/cancel.js";
import {isSandboxPromise} from "../interp/values.js";
import {hashSource} from "../parse/hash.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each([
  ["dump", "let total=0; for(let i=0;i<200;i++)total+=i; return total+await wait()", 19907],
  ["module", "let total=0; for(let i=0;i<200;i++)total+=i; return total+await wait()", 19907],
  ["loop", "let total=0; for(let i=0;i<200;i++)total+=i; return total+await wait()", 19907],
  ["operand", "function work(){let total=0;for(let i=0;i<200;i++)total+=i;return total} return work()+await wait()", 19907],
  ["finally", "let total=0;for(let i=0;i<200;i++)total+=i;try{return total}finally{await wait()}", 19900],
  ["alias", "const a={total:0};const b=a;for(let i=0;i<200;i++)a.total+=i;await wait();return [a===b,a.total]", [true,19900]]
] as const)("restores a top-level %s frame without repeating its prefix", async (_name, body, expected) => {
  const source = (_name === "module" || _name === "dump") ? body : `{${body}}`;
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: (value: number) => void;
  let yielded!: (snapshot: InterpreterSnapshot) => void;
  const suspended = new Promise<InterpreterSnapshot>(resolve => {yielded = resolve});
  const bindings = wrapCallerInjectedBindings({
    wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve}), "re-issue")
  }, {budget, hostCalls: journal});
  const parsed = parseModule(source);
  const execution = interpret((_name === "module" || _name === "dump") ? createExecutionRoot(parsed) : parsed.body[0]!, {budget, bindings,
    onYield: point => {if (point.kind === "await") yielded(point.snapshot())}});
  const snapshot = await Promise.race([suspended, execution.then(result => {throw new Error(`No suspension: ${JSON.stringify(result)}`)})]);
  const frame = snapshot.execution;
  const records = journal.snapshot();
  const replay = journal.snapshotReplay();
  let wire: ReturnType<typeof serialize> | undefined;
  try {
    assert(isSandboxPromise(frame), "the suspended root must own a durable execution frame");
    wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    if (_name === "dump") {
      const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings: {frame}})), {source});
      wire.heap = portable.heap;
      wire.scopeChain[0]!.bindings.frame = portable.bindings.frame;
    }
  } finally {finish(7); await execution;}
  const nextBudget = new Budget({maxSteps: 50});
  const nextJournal = new HostCallJournal(hashSource(source), records, undefined, replay, nextBudget);
  wrapCallerInjectedBindings({wait: declareHostOperation(() => Promise.resolve(7), "re-issue")}, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("frame");
  assert(binding.found);
  expect(await awaitSandboxValue(binding.value, undefined, nextBudget)).toMatchObject({kind: "return", hasValue: true, value: expected});
});


it("keeps a returned promise as the execution result without awaiting it", async () => {
  const source = "{await wait();return pending()}";
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  const finishes: Array<() => void> = [];
  const bindings = wrapCallerInjectedBindings({
    wait: declareHostOperation(() => Promise.resolve(), "re-issue"),
    pending: declareHostOperation(() => new Promise<void>(resolve => finishes.push(resolve)), "re-issue")
  }, {budget, hostCalls: journal});
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  expect(isSandboxPromise(result.returnValue)).toBe(true);
  finishes.forEach(finish => finish());
});

it("preserves a root frame through successive suspensions and repeated restoration", async () => {
  const source = `{let total=0;for(let i=0;i<200;i++)total+=i;
    const events=[];try{events.push("first");total+=await read();events.push("second");total+=await read();return {total,events}}
    finally{events.push("finally")}}`;
  let budget = new Budget();
  let journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: () => void;
  let yielded!: (snapshot: InterpreterSnapshot) => void;
  const suspended = new Promise<InterpreterSnapshot>(resolve => {yielded = resolve});
  let reads = 0;
  const bindings = wrapCallerInjectedBindings({read: declareHostOperation(() => ++reads === 1
    ? new Promise<void>(resolve => {finish = resolve}) : Promise.resolve(0), "re-issue")}, {budget, hostCalls: journal});
  const original = interpret(parseModule(source).body[0]!, {budget, bindings,
    onYield: point => {if (point.kind === "await") yielded(point.snapshot())}});
  let frame = (await suspended).execution;
  assert(isSandboxPromise(frame));
  let wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  let records = journal.snapshot();
  let replay = journal.snapshotReplay();
  finish();
  await original;
  let finishRestored!: () => void;
  for (let cycle = 0; cycle < 2; cycle++) {
    budget = new Budget({maxSteps: 80});
    journal = new HostCallJournal(hashSource(source), records, undefined, replay, budget);
    let waiting!: () => void;
    const nextSuspension = new Promise<void>(resolve => {waiting = resolve});
    let calls = 0;
    wrapCallerInjectedBindings({read: declareHostOperation(() => {
      calls++;
      if (cycle === 1) return Promise.resolve(9);
      if (calls === 1) return Promise.resolve(7);
      waiting();
      return new Promise<void>(resolve => {finishRestored = resolve});
    }, "re-issue")}, {budget, hostCalls: journal});
    journal.resumeExecution();
    const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget, hostCalls: journal});
    const binding = restored.currentScope.lookup("frame");
    assert(binding.found && isSandboxPromise(binding.value));
    frame = binding.value;
    if (cycle === 0) {
      await nextSuspension;
      await new Promise<void>(resolve => setImmediate(resolve));
      wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame}}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      records = journal.snapshot();
      replay = journal.snapshotReplay();
    } else {
      expect(await awaitSandboxValue(frame, undefined, budget)).toMatchObject({kind: "return", value: {
        total: 19916, events: ["first", "second", "finally"]
      }});
      expect(calls).toBe(1);
    }
  }
  finishRestored();
});

it("finishes a single top-level await using declaration", async () => {
  const {run} = await import("../run.js");
  await expect(run("await using r = { [Symbol.asyncDispose]: () => Promise.resolve() };"))
    .resolves.toMatchObject({ok:true});
}, 2000);

it.each([
  ["root", 'try {await wait();return "missed"}catch(e){return e.name}'],
  ["nested", 'async function inner(){try{await wait();return "missed"}catch(e){return e.name}}return await inner()']
])("delivers cancellation to the restored %s await", async (_name, body) => {
  const source=`{${body}}`;
  const budget=new Budget();
  const journal=new HostCallJournal(hashSource(source),[],undefined,undefined,budget);
  let finish!:()=>void;
  let yielded!:(snapshot:InterpreterSnapshot)=>void;
  const suspended=new Promise<InterpreterSnapshot>(resolve=>{yielded=resolve});
  const bindings=wrapCallerInjectedBindings({wait:declareHostOperation(()=>new Promise<void>(resolve=>{finish=resolve}),"re-issue")},{budget,hostCalls:journal});
  const original=interpret(parseModule(source).body[0]!,{budget,bindings,onYield:point=>{if(point.kind==="await")yielded(point.snapshot())}});
  const frame=(await Promise.race([suspended, original.then(() => {throw new Error("Execution did not suspend")} )])).execution;
  const wire=serialize({source,currentAstNodeId:1,scopeChain:[{id:"module",bindings:{frame}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const records=journal.snapshot(), replay=journal.snapshotReplay();
  finish();await original;
  const signal=new AbortController();
  const nextBudget=new Budget();
  const nextJournal=new HostCallJournal(hashSource(source),records,undefined,replay,nextBudget);
  wrapCallerInjectedBindings({wait:declareHostOperation(()=>new Promise<void>(()=>{}),"re-issue")},{budget:nextBudget,hostCalls:nextJournal,signal:signal.signal});
  nextJournal.resumeExecution();
  const restored=restore(wire,{source,budget:nextBudget,hostCalls:nextJournal,signal:signal.signal});
  const binding=restored.currentScope.lookup("frame");assert(binding.found);
  signal.abort();
  await expect(awaitSandboxValue(binding.value,undefined,nextBudget)).resolves.toMatchObject({kind:"return",value:"AbortError"});
});

it.each([
  ["block", "123; var x=(await wait(),1);",123],
  ["loop", "for(let i=0;i<2;i++){i+123;var x=(await wait(),1);}",124],
  ["switch", "switch(1){case 1:123;var x=(await wait(),1);}",123],
  ["while", "let i=0;while(i++<2){i+123;var x=(await wait(),1);}",125],
  ["do", "let i=0;do{i+123;var x=(await wait(),1);}while(++i<2)",124],
  ["for-in", "for(const key in {a:1,b:2}){key;var x=(await wait(),1);}","b"],
  ["for-of", "for(const value of [123,124]){value;var x=(await wait(),1);}",124],
  ["try", "try{123;var x=(await wait(),1);}finally{}",123],
  ["catch", "try{throw 0}catch(e){123;var x=(await wait(),1);}",123],
  ["break", "while(true){123;var x=(await wait(),1);break}",123]
] as const)("preserves the %s script completion before suspension", async (_name,source,expected) => {
  const budget=new Budget();
  const journal=new HostCallJournal(hashSource(source),[],undefined,undefined,budget);
  let finish!:()=>void;
  let yielded!:(snapshot:InterpreterSnapshot)=>void;
  const suspended=new Promise<InterpreterSnapshot>(resolve=>{yielded=resolve});
  let calls=0;
  const bindings=wrapCallerInjectedBindings({wait:declareHostOperation(()=>++calls===1?new Promise<void>(resolve=>{finish=resolve}):Promise.resolve(),"re-issue")},{budget,hostCalls:journal});
  const original=interpret(createExecutionRoot(parseModule(source)),{budget,scope:new Scope(createBuiltinBindings({budget})).child(bindings,{globalEnvironment:true}),useScopeDirectly:true,script:{strict:false},onYield:point=>{if(point.kind==="await")yielded(point.snapshot())}});
  const frame=(await Promise.race([suspended, original.then(() => {throw new Error("Execution did not suspend")} )])).execution;
  const wire=serialize({source,currentAstNodeId:0,scopeChain:[{id:"module",bindings:{frame}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const portable=restoreDump(JSON.parse(serializeSafeJSSnapshot({version:2,sourceHash:hashSource(source),bindings:{frame}})),{source});
  wire.heap=portable.heap;
  wire.scopeChain[0]!.bindings.frame=portable.bindings.frame;
  const records=journal.snapshot(), replay=journal.snapshotReplay();
  finish();await expect(original).resolves.toMatchObject({returnValue:expected});
  const nextBudget=new Budget();
  const nextJournal=new HostCallJournal(hashSource(source),records,undefined,replay,nextBudget);
  wrapCallerInjectedBindings({wait:declareHostOperation(()=>Promise.resolve(),"re-issue")},{budget:nextBudget,hostCalls:nextJournal});
  nextJournal.resumeExecution();
  const restored=restore(wire,{source,budget:nextBudget,hostCalls:nextJournal});
  const binding=restored.currentScope.lookup("frame");assert(binding.found);
  await expect(awaitSandboxValue(binding.value,undefined,nextBudget)).resolves.toMatchObject({kind:"normal",hasValue:true,value:expected});
});

it("restores disposal of a single top-level await using declaration", async () => {
  const source = "await using resource = { [Symbol.asyncDispose]: () => wait() };";
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: () => void;
  let yielded!: (snapshot: InterpreterSnapshot) => void;
  const suspended = new Promise<InterpreterSnapshot>(resolve => { yielded = resolve; });
  const bindings = wrapCallerInjectedBindings({
    wait: declareHostOperation(() => new Promise<void>(resolve => { finish = resolve; }), "re-issue")
  }, { budget, hostCalls: journal });
  let activeCaptures = 0;
  const original = interpret(parseModule(source).body[0]!, {
    budget, bindings: {...createBuiltinBindings({budget}), ...bindings},
    onExecution: frame => {
      expect(() => serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame}}],
        callStack: [], pendingPromises: [], moduleBindings: {}})).toThrow(SnapshotNotReadyError);
      activeCaptures++;
    },
    onYield: point => { if (point.kind === "await") yielded(point.snapshot()); }
  });
  const frame = (await Promise.race([suspended, original.then(() => { throw new Error("Execution did not suspend"); })])).execution;
  const capture = () => serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  expect(activeCaptures).toBe(1);
  const wire = capture();
  const records = journal.snapshot(), replay = journal.snapshotReplay();
  finish();
  await expect(original).resolves.toMatchObject({ok: true});
  const nextBudget = new Budget();
  const nextJournal = new HostCallJournal(hashSource(source), records, undefined, replay, nextBudget);
  wrapCallerInjectedBindings({wait: declareHostOperation(() => Promise.resolve(), "re-issue")}, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(wire, {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("frame");
  assert(binding.found);
  await expect(awaitSandboxValue(binding.value, undefined, nextBudget)).resolves.toMatchObject({kind: "normal", hasValue: false});
});
