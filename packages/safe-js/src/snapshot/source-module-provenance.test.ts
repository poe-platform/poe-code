import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {HostCallJournal} from "../interp/host-call.js";
import {declareHostOperation, wrapCallerInjectedBindings} from "../interp/host-bridge.js";
import {awaitSandboxValue} from "../interp/cancel.js";
import type {InterpreterSnapshot} from "../interp/interpreter.js";
import {SandboxJobQueue} from "../interp/jobs.js";
import {Scope} from "../interp/scope.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {isSandboxClosure} from "../interp/values.js";
import {SourceModuleGraph} from "../modules/source-graph.js";
import {createModuleEnvironment} from "../modules/registry.js";
import {hashSource} from "../parse/hash.js";
import {serializeSafeJSSnapshot} from "./dump-format.js";
import {restore as restoreDump} from "../restore.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it.each(["serialize", "dump"])("retains full module source identities through repeated %s checkpoints", async format => {
  const source = "return 0";
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}),
    resolver: name => name === "counter" ? {id: name, source: "export let count=0;export function step(){return ++count}"} : undefined});
  try {
    const first = await graph.evaluateSource({id: "one", source: 'import {step} from "counter";export function read(){return step()}'});
    const second = await graph.evaluateSource({id: "two", source: "export let count=10;export function read(){return ++count}"});
    let bindings = {first: first.read, second: second.read};
    for (let cycle = 0; cycle < 3; cycle++) {
      const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings}],
        callStack: [], pendingPromises: [], moduleBindings: {}});
      if (format === "dump") {
        const portable = restoreDump(JSON.parse(serializeSafeJSSnapshot({version: 2, sourceHash: hashSource(source), bindings})), {source});
        wire.heap = portable.heap;
        wire.scopeChain[0]!.bindings = portable.bindings;
      }
      const restored = restore(JSON.parse(JSON.stringify(wire)), {source});
      bindings = {first: restored.currentScope.lookup("first").value, second: restored.currentScope.lookup("second").value};
      for (const [name, offset] of [["first", 1], ["second", 11]] as const) {
        const closure = bindings[name];
        assert(isSandboxClosure(closure));
        expect(await invokeBuiltinClosure(closure, [], restored.budget, undefined, undefined)).toBe(cycle + offset);
      }
    }
  } finally {graph.close();}
});

it("resumes a source module root without repeating its completed prefix", async () => {
  const source = "return 0";
  const budget = new Budget();
  const jobs = new SandboxJobQueue();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let release!: () => void;
  let yielded!: (value: InterpreterSnapshot) => void;
  const suspended = new Promise<InterpreterSnapshot>(resolve => {yielded = resolve;});
  const bindings = wrapCallerInjectedBindings({wait: declareHostOperation(() => new Promise<void>(resolve => {release = resolve;}), "re-issue")},
    {budget, hostCalls: journal});
  const graph = new SourceModuleGraph({scope: new Scope(bindings), budget, jobs,
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => undefined,
    onYield: point => {if (point.kind === "await") yielded(point.snapshot());}});
  try {
    const original = graph.evaluateSource({id: "entry", source: "export let total=0;for(let i=0;i<200;i++)total+=i;await wait();total++;export function read(){return total}"});
    const snapshot = await suspended;
    await jobs.drain();
    const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {frame: snapshot.execution, read: snapshot.bindings.read}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const records = journal.snapshot(), replay = journal.snapshotReplay();
    release();
    await original;
    // The source is recompiled, but the 200-iteration guest prefix must not run again.
    const nextBudget = new Budget({maxSteps: 500});
    const nextJournal = new HostCallJournal(hashSource(source), records, undefined, replay, nextBudget);
    wrapCallerInjectedBindings({wait: declareHostOperation(() => Promise.resolve(), "re-issue")}, {budget: nextBudget, hostCalls: nextJournal});
    nextJournal.resumeExecution();
    const restored = restore(wire, {source, budget: nextBudget, hostCalls: nextJournal});
    await awaitSandboxValue(restored.currentScope.lookup("frame").value, undefined, nextBudget);
    const read = restored.currentScope.lookup("read").value;
    assert(isSandboxClosure(read));
    expect(await invokeBuiltinClosure(read, [], nextBudget, undefined, undefined)).toBe(19901);
  } finally {release?.(); graph.close();}
});

it("retains class, generator and template identities from a source module", async () => {
  const source = "return 0";
  const budget = new Budget();
  const graph = new SourceModuleGraph({scope: new Scope(), budget,
    modules: createModuleEnvironment(undefined, {budget}), resolver: () => undefined});
  try {
    const namespace = await graph.evaluateSource({id: "entry", source: `
      export class C { #value=7; read(){return this.#value} }
      export function* values(){yield 3;yield 5}
      const iterator=values();iterator.next();
      function tag(s){return s}function template(){return tag\`site\`}
      const first=template();
      export function read(){return [new C().read(),iterator.next().value,template()===first]}`});
    const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {read: namespace.read}}],
      callStack: [], pendingPromises: [], moduleBindings: {}});
    const restored = restore(wire, {source});
    const read = restored.currentScope.lookup("read").value;
    assert(isSandboxClosure(read));
    expect(await invokeBuiltinClosure(read, [], restored.budget, undefined, undefined)).toEqual([7,5,true]);
  } finally {graph.close();}
});
