import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {awaitSandboxValue} from "../interp/cancel.js";
import {HostCallJournal} from "../interp/host-call.js";
import {declareHostOperation, wrapCallerInjectedBindings} from "../interp/host-bridge.js";
import {interpret, type InterpreterSnapshot} from "../interp/interpreter.js";
import {SandboxJobQueue} from "../interp/jobs.js";
import {isSandboxPromise} from "../interp/values.js";
import {createExecutionRoot} from "../parse/execution-root.js";
import {hashSource} from "../parse/hash.js";
import {parseModule} from "../parse/parser.js";
import {restore} from "./restore.js";
import {serialize} from "./serialize.js";

it.each([
  ["root", "await wait();await wait();return 7", 1],
  ["existing inner frame", "async function inner(){await wait();await wait();return 7}return await inner()", 1],
  ["restored function", "async function inner(){await wait();return 7}await wait();return await inner()", 2],
  ["detached function", "async function inner(){await wait()}await wait();inner();return 7", 1],
  ["new function", "await wait();return await (async()=>{await wait();return 7})()", 2],
] as const)("reports every parked await in the %s before and after restore", async (_name, source, expected) => {
  const budget = new Budget();
  const jobs = new SandboxJobQueue();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let release!: () => void;
  let entered!: () => void;
  const nextCall = new Promise<void>(resolve => {entered = resolve;});
  let calls = 0;
  let yielded!: (snapshot: InterpreterSnapshot) => void;
  const suspended = new Promise<InterpreterSnapshot>(resolve => {yielded = resolve;});
  const yields: number[] = [];
  const bindings = wrapCallerInjectedBindings({wait: declareHostOperation(() => new Promise<void>(resolve => {
    release = resolve;
    if (++calls === 2) entered();
  }), "re-issue")}, {budget, hostCalls: journal});
  const original = interpret(createExecutionRoot(parseModule(source)), {budget, jobs, bindings, onYield: point => {
    if (point.kind === "await") {yields.push(point.nodeId!); yielded(point.snapshot());}
  }});
  const frame = (await suspended).execution;
  await jobs.drain();
  const wire = serialize({source, currentAstNodeId: 0, scopeChain: [{id: "module", bindings: {frame}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const records = journal.snapshot(), replay = journal.snapshotReplay();
  yields.length = 0;
  release();
  await nextCall;
  await jobs.drain();
  if (_name === "detached function") await original;
  const freshYields = [...yields];
  release();
  await expect(original).resolves.toMatchObject({ok: true, returnValue: 7});

  const nextBudget = new Budget();
  const nextJobs = new SandboxJobQueue();
  const nextJournal = new HostCallJournal(hashSource(source), records, undefined, replay, nextBudget);
  calls = 0;
  const restoredCall = new Promise<void>(resolve => {entered = resolve;});
  wrapCallerInjectedBindings({wait: declareHostOperation(() => ++calls === 1 ? Promise.resolve() : new Promise<void>(resolve => {
    release = resolve; entered();
  }), "re-issue")}, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restoredYields: number[] = [];
  const restored = restore(wire, {source, budget: nextBudget, jobs: nextJobs, hostCalls: nextJournal,
    onYield: point => {if (point.kind === "await") restoredYields.push(point.nodeId!);}});
  const binding = restored.currentScope.lookup("frame");
  assert(binding.found && isSandboxPromise(binding.value));
  await restoredCall;
  await nextJobs.drain();
  if (_name === "detached function") await binding.value.promise;
  const parkedYields = [...restoredYields];
  release();
  await expect(awaitSandboxValue(binding.value, undefined, nextBudget)).resolves.toMatchObject({kind: "return", value: 7});
  expect(freshYields).toHaveLength(expected);
  expect(parkedYields).toEqual(freshYields);
});
