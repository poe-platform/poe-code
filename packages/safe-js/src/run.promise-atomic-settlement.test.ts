import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {Budget} from "./interp/budget.js";
import {HostCallJournal} from "./interp/host-call.js";
import {wrapCallerInjectedBindings} from "./interp/host-bridge.js";
import {hashSource} from "./parse/hash.js";
import {restore} from "./snapshot/restore.js";
import {serialize} from "./snapshot/serialize.js";

it("retains settlement before restored atomic-wait registration", async () => {
  const source = `
    const view = new Int32Array(new SharedArrayBuffer(4));
    const wait = Atomics.waitAsync(view, 0, 0);
    let calls = 0;
    const value = {get then() { calls++; mark(); return undefined; }};
    const result = await Promise.resolve().then(() => value);
    Atomics.notify(view, 0);
    return [result === value, calls, await wait.value];
  `;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {
    bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}
  });
  await Promise.race([entered.promise, execution.then(() => {
    throw new Error("Missing atomic checkpoint");
  })]);
  let snapshot;
  try {
    await execution.pause();
    snapshot = JSON.parse(await dump(execution));
  } finally {
    execution.resume();
    expect(await execution).toMatchObject({ok: true, returnValue: [true, 1, "ok"]});
  }
  const budget = new Budget();
  const hostCalls = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  wrapCallerInjectedBindings({mark: () => {
    throw new Error("Repeated resolution work");
  }}, {budget, hostCalls});
  const restored = restore({
    sourceHash: hashSource(source), currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: {
      execution: snapshot.execution,
      ...(snapshot.queuedPromiseJobs === undefined ? {} : {queuedPromiseJobs: snapshot.queuedPromiseJobs})
    }}],
    heap: snapshot.heap, callStack: [], pendingPromises: [], moduleBindings: {}
  }, {source, budget, hostCalls});
  // Capture before activateAtomicWaits attaches the restored reactions.
  const second = serialize({
    source, currentAstNodeId: 0,
    scopeChain: [{id: "root", bindings: restored.currentScope.snapshot().bindings}],
    callStack: [], pendingPromises: [], moduleBindings: {}
  });
  const reaction = Object.values(second.heap!).find(node =>
    node.kind === "promise-reaction" && node.call !== undefined);
  expect(reaction).toHaveProperty("settlement");
  const secondBudget = new Budget();
  const secondJournal = new HostCallJournal(hashSource(source), [], undefined, undefined, secondBudget);
  wrapCallerInjectedBindings({mark: () => {
    throw new Error("Repeated resolution work");
  }}, {budget: secondBudget, hostCalls: secondJournal});
  expect(() => restore(JSON.parse(JSON.stringify(second)), {
    source, budget: secondBudget, hostCalls: secondJournal
  })).not.toThrow();
});
