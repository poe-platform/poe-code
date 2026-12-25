import {createBuiltinBindings} from "../interp/globals.js";
import {run} from "../run.js";
import {createSandboxPromiseRejectionTracker, withSandboxPromiseRejectionTracker} from "../interp/promise-tracker.js";
import {interpret} from "../interp/interpreter.js";
import {parseModule} from "../parse/parser.js";
import {assert, expect, it} from "vitest";
import {Budget} from "../interp/budget.js";
import {HostCallJournal, HostCallResumabilityError} from "../interp/host-call.js";
import {declareHostOperation, wrapCallerInjectedBindings} from "../interp/host-bridge.js";
import {invokeBuiltinClosure} from "../interp/builtin-call.js";
import {awaitSandboxValue} from "../interp/cancel.js";
import {isSandboxClosure, isSandboxPromise, measureSandboxData} from "../interp/values.js";
import {hashSource} from "../parse/hash.js";
import {serialize} from "./serialize.js";
import {restore} from "./restore.js";

it("restores a pending host call with its evaluated arguments and rebound capability", async () => {
  const source="0";
  const budget=new Budget();
  const journal=new HostCallJournal(hashSource(source),[],undefined,undefined,budget);
  let finish!: (value:number)=>void;
  const pending=new Promise<number>(resolve=>{finish=resolve});
  const bindings=wrapCallerInjectedBindings({read:declareHostOperation(()=>pending,"re-issue")},{budget,hostCalls:journal});
  assert(isSandboxClosure(bindings.read));
  const value=await invokeBuiltinClosure(bindings.read,[{value:7}],budget,undefined,undefined);
  assert(isSandboxPromise(value));
  const wire=serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{value,read:bindings.read}}],callStack:[],pendingPromises:[],moduleBindings:{}});
  const nextBudget=new Budget();
  const resumedJournal=new HostCallJournal(hashSource(source),journal.snapshot(),undefined,journal.snapshotReplay(),nextBudget);
  const calls:unknown[]=[];
  wrapCallerInjectedBindings({read:declareHostOperation((arg:unknown)=>{calls.push(arg);return Promise.resolve(11)},"re-issue")},
    {budget:nextBudget,hostCalls:resumedJournal});
  resumedJournal.resumeExecution();
  const restored=restore(JSON.parse(JSON.stringify(wire)),{source,budget:nextBudget,hostCalls:resumedJournal});
  const result=restored.currentScope.lookup("value");
  assert(result.found);
  expect(await awaitSandboxValue(result.value,undefined,nextBudget)).toBe(11);
  expect(calls).toEqual([{value:7}]);
  finish(7);
  expect(await value.promise).toBe(7);
});

it("resumes concurrent host calls by identity across repeated checkpoints", async () => {
  const source = "0";
  let budget = new Budget();
  let journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  const unresolved: Array<(value: number) => void> = [];
  let bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(() => new Promise<number>(resolve => unresolved.push(resolve)), "re-issue")
  }, {budget, hostCalls: journal});
  assert(isSandboxClosure(bindings.read));
  const arg = {value: 7};
  const first = await invokeBuiltinClosure(bindings.read, [arg, arg], budget, undefined, undefined);
  arg.value = 9;
  const second = await invokeBuiltinClosure(bindings.read, [arg, arg], budget, undefined, undefined);
  let roots = {second, first, alias: first, read: bindings.read};
  for (let cycle = 0; cycle < 2; cycle++) {
    const wire = serialize({source, currentAstNodeId: 1,
      scopeChain: [{id: "module", bindings: roots}], callStack: [], pendingPromises: [], moduleBindings: {}});
    budget = new Budget();
    journal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), budget);
    const calls: unknown[] = [];
    bindings = wrapCallerInjectedBindings({
      read: declareHostOperation((a: unknown, b: unknown) => {
        calls.push([a, a === b]);
        return cycle === 0 ? new Promise<number>(resolve => unresolved.push(resolve)) : Promise.resolve(11);
      }, "re-issue")
    }, {budget, hostCalls: journal});
    journal.resumeExecution();
    const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget, hostCalls: journal});
    roots = Object.fromEntries(Object.keys(roots).map(name => {
      const binding = restored.currentScope.lookup(name);
      assert(binding.found);
      return [name, binding.value];
    })) as typeof roots;
    expect(roots.alias).toBe(roots.first);
    expect(calls).toEqual([[{value: 9}, true], [{value: 7}, true]]);
    if (cycle === 1) {
      expect(await awaitSandboxValue(roots.first, undefined, budget)).toBe(11);
      expect(await awaitSandboxValue(roots.second, undefined, budget)).toBe(11);
      assert(isSandboxClosure(roots.read));
      await invokeBuiltinClosure(roots.read, [1, 1], budget, undefined, undefined);
      expect(journal.snapshotReplay().calls.map(record => record.id.split(":").at(-1))).toEqual(["1", "2", "3"]);
    }
  }
  for (const finish of unresolved) finish(0);
});


it.each(["fulfill", "reject", "reconcile"] as const)("resumes the awaiting function and its finally block (%s)", async outcome => {
  const source = `{
    const events = [];
    const pending = (async () => {
      let total = 0;
      for (let i = 0; i < 200; i++) total += i;
      try {return total + await read(7)}
      catch (error) {return error.message}
      finally {events.push("finally")}
    })();
    return {pending, events};
  }`;
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve}),
      outcome === "reconcile" ? "read-side-effect" : "re-issue")
  }, {budget, hostCalls: journal});
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  const wire = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {result: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget({maxSteps: 50});
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(),
    request => ({...request, outcome: {status: "fulfilled", value: 11}}), journal.snapshotReplay(), nextBudget);
  let called = 0;
  wrapCallerInjectedBindings({
    read: declareHostOperation(() => {
      called++;
      return outcome === "reject" ? Promise.reject(new Error("read failed")) : Promise.resolve(11);
    }, outcome === "reconcile" ? "read-side-effect" : "re-issue")
  }, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const tracker = createSandboxPromiseRejectionTracker();
  await withSandboxPromiseRejectionTracker(tracker, async () => {
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("result");
  assert(binding.found);
  const value = binding.value as {pending: import("../interp/values.js").SandboxPromise; events: string[]};
  expect(await awaitSandboxValue(value.pending, undefined, nextBudget)).toBe(outcome === "reject" ? "read failed" : 19911);
  expect(value.events).toEqual(["finally"]);
  expect(called).toBe(outcome === "reconcile" ? 0 : 1);
  });
  expect(await tracker.findUnhandledRejection()).toBeUndefined();
  finish(0);
});

it("accounts for retained host arguments while the operation is pending", async () => {
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource("0"), [], undefined, undefined, budget);
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve}), "re-issue")
  }, {budget, hostCalls: journal});
  assert(isSandboxClosure(bindings.read));
  const value = await invokeBuiltinClosure(bindings.read, ["x".repeat(10_000)], budget, undefined, undefined);
  expect(measureSandboxData([value])).toBeGreaterThanOrEqual(10_000);
  finish(1);
  assert(isSandboxPromise(value));
  await value.promise;
  expect(measureSandboxData([value])).toBeLessThan(10_000);
});

it.each(["return", "throw"])("does not repeat a completed guest callback when reconnecting its host operation (%s)", async completion => {
  const source = `{
    const events = [];
    const pending = (async () => await read(() => {events.push("callback"); ${completion} 7}))();
    return {pending, events};
  }`;
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let callbackDone!: () => void;
  const called = new Promise<void>(resolve => {callbackDone = resolve});
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(async (callback: () => Promise<number>) => {
      await callback().catch(error => error);
      callbackDone();
      return new Promise<number>(resolve => {finish = resolve});
    }, "re-issue")
  }, {budget, hostCalls: journal});
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  await called;
  const wire = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {result: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget();
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), nextBudget);
  wrapCallerInjectedBindings({
    read: declareHostOperation(async (callback: () => Promise<number>) => await callback().catch(error => error), "re-issue")
  }, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("result");
  assert(binding.found);
  const value = binding.value as {pending: import("../interp/values.js").SandboxPromise; events: string[]};
  expect(await awaitSandboxValue(value.pending, undefined, nextBudget)).toBe(7);
  expect(value.events).toEqual(["callback"]);
  finish(7);
});

it("keeps current shared memory when reconciling a pending operation", async () => {
  const source = "0";
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  const {createSharedArrayBufferStorage} = await import("../interp/shared-array-buffer.js");
  const buffer = createSharedArrayBufferStorage(4, undefined, budget);
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation((value: SharedArrayBuffer) => {
      new Uint8Array(value)[0] = 1;
      return new Promise<number>(resolve => {finish = resolve});
    }, "read-side-effect")
  }, {budget, hostCalls: journal});
  assert(isSandboxClosure(bindings.read));
  const pending = await invokeBuiltinClosure(bindings.read, [buffer], budget, undefined, undefined);
  new Uint8Array(buffer)[0] = 2;
  const wire = serialize({source, currentAstNodeId: 1,
    scopeChain: [{id: "module", bindings: {buffer, pending}}], callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget();
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(),
    request => ({...request, outcome: {status: "fulfilled", value: 11}}), journal.snapshotReplay(), nextBudget);
  wrapCallerInjectedBindings({
    read: declareHostOperation(() => {throw new Error("Must reconcile");}, "read-side-effect")
  }, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const value = restored.currentScope.lookup("pending");
  const restoredBuffer = restored.currentScope.lookup("buffer");
  assert(value.found && restoredBuffer.found);
  expect(await awaitSandboxValue(value.value, undefined, nextBudget)).toBe(11);
  expect(new Uint8Array(restoredBuffer.value as SharedArrayBuffer)[0]).toBe(2);
  finish(7);
});

it("reconnects a module operation when only its pending promise is reachable", async () => {
  const source = "0";
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve}), "re-issue")
  }, {budget, hostCalls: journal, moduleId: "fixture", moduleCapabilities: new Map()});
  assert(isSandboxClosure(bindings.read));
  const pending = await invokeBuiltinClosure(bindings.read, [7], budget, undefined, undefined);
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {pending}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget();
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), nextBudget);
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal,
    modules: {fixture: {read: declareHostOperation((value: number) => Promise.resolve(value + 4), "re-issue")}}});
  const value = restored.currentScope.lookup("pending");
  assert(value.found);
  expect(await awaitSandboxValue(value.value, undefined, nextBudget)).toBe(11);
  finish(7);
});

it("resumes an async guest callback already awaiting another host operation", async () => {
  const source = `{
    const events = [];
    const pending = (async () => await read(async () => {
      events.push("before");
      let total = 0; for (let i = 0; i < 200; i++) total += i;
      const value = await wait();
      events.push("after");
      return total + value;
    }))();
    return {pending, events};
  }`;
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let ready!: () => void;
  const waiting = new Promise<void>(resolve => {ready = resolve});
  let finish!: (value: number) => void;
  const bindings = wrapCallerInjectedBindings({
    read: declareHostOperation(async (callback: () => Promise<number>) => await callback(), "re-issue"),
    wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve; ready()}), "re-issue")
  }, {budget, hostCalls: journal});
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  await waiting;
  await new Promise<void>(resolve => setImmediate(resolve));
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {result: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget({maxSteps: 50});
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), nextBudget);
  wrapCallerInjectedBindings({
    read: declareHostOperation(async (callback: () => Promise<number>) => await callback(), "re-issue"),
    wait: declareHostOperation(() => Promise.resolve(7), "re-issue")
  }, {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("result");
  assert(binding.found);
  const value = binding.value as {pending: import("../interp/values.js").SandboxPromise; events: string[]};
  expect(await awaitSandboxValue(value.pending, undefined, nextBudget)).toBe(19907);
  expect(value.events).toEqual(["before", "after"]);
  finish(7);
});

it("does not serialize an async callback result before its frame reaches suspension", async () => {
  const source = "{return async () => {let total = 0; for (let i = 0; i < 200; i++) total += i; return total}}";
  const budget = new Budget();
  const result = await interpret(parseModule(source).body[0]!, {budget});
  assert(result.ok && isSandboxClosure(result.returnValue));
  const pending = result.returnValue.call([]);
  assert(isSandboxPromise(pending));
  expect(() => serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {pending}}],
    callStack: [], pendingPromises: [], moduleBindings: {}})).toThrow("active async function");
  expect(await pending.promise).toBe(19900);
});


it.each([
  ['new Error("boom")', 'Error', 'boom'],
  ['new TypeError("bad", {cause: new Error("root")})', 'TypeError', 'bad'],
  ['new AggregateError([new Error("a")], "agg")', 'AggregateError', 'agg'],
  ['Object.assign(new Error("custom"), {code: 7})', 'Error', 'custom']
])("passes Error arguments to synchronous journaled host calls (%s)", async (expression, name, message) => {
  const result = await run(`return send(${expression});`, {bindings: {
    send: (error: Error & {code?: number; errors?: Error[]}) => {
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe(name);
      if (name === "TypeError") expect(error.cause).toBeInstanceOf(Error);
      if (name === "AggregateError") expect(error.errors![0]).toBeInstanceOf(Error);
      if (message === "custom") expect(error.code).toBe(7);
      return error.message;
    }
  }});
  expect(result).toMatchObject({ok: true, returnValue: message});
});

it.each([["return", false], ["throw", false], ["return", true], ["throw", true]] as const)("preserves callback Error values over repeated restore (%s, async=%s)", async (completion, asynchronous) => {
  const source = `{
    const events = [];
    const pending = (async () => {
      try {const value = await read(${asynchronous ? "async" : ""} () => {events.push("callback"); ${asynchronous ? "await wait();" : ""} ${completion} new TypeError("bad", {cause: new Error("root")})});
        return value instanceof TypeError;}
      catch (error) {return error instanceof TypeError;}
    })();
    return {pending, events};
  }`;
  let budget = new Budget();
  let journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  const finishes: Array<() => void> = [];
  let called!: () => void;
  const errors: Error[] = [];
  const host = declareHostOperation(async (callback: () => Promise<Error>) => {
    const error = await callback().catch(error => error);
    errors.push(error);
    called();
    await new Promise<void>(resolve => finishes.push(resolve));
    if (completion === "throw") throw error;
    return error;
  }, "re-issue");
  let ready = new Promise<void>(resolve => {called = resolve});
  let waiting!: () => void;
  const suspended = new Promise<void>(resolve => {waiting = resolve});
  const bindings = {...createBuiltinBindings({budget}), ...wrapCallerInjectedBindings({read: host,
    wait: declareHostOperation(() => new Promise<void>(resolve => {finishes.push(resolve); waiting()}), "re-issue")
  }, {budget, hostCalls: journal})};
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  let root = result.returnValue;
  await (asynchronous ? suspended : ready);
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let cycle = 0; cycle < 2; cycle++) {
    const wire = serialize({source, currentAstNodeId: 1,
      scopeChain: [{id: "module", bindings: {root}}], callStack: [], pendingPromises: [], moduleBindings: {}});
    budget = new Budget();
    journal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), budget);
    wrapCallerInjectedBindings({read: host, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}, {budget, hostCalls: journal});
    journal.resumeExecution();
    ready = new Promise<void>(resolve => {called = resolve});
    const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget, hostCalls: journal});
    const binding = restored.currentScope.lookup("root");
    assert(binding.found);
    root = binding.value;
    // Let the host assertions reject the guest promise instead of hanging this test.
    const value = root as {pending: import("../interp/values.js").SandboxPromise; events: string[]};
    await Promise.race([ready, value.pending.promise]);
    expect(value.events).toEqual(["callback"]);
  }
  finishes.forEach(finish => finish());
  for (const error of errors) {
    expect(error).toBeInstanceOf(TypeError);
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe("root");
  }
  const value = root as {pending: import("../interp/values.js").SandboxPromise};
  expect(await awaitSandboxValue(value.pending, undefined, budget)).toBe(true);
});


it.each(["missing", "changed"])("fails recovery when the host journal is %s", async mismatch => {
  const source = "{return (async () => {try {return await read(1)} catch {return 'caught'}})()}";
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: () => void;
  const bindings = wrapCallerInjectedBindings({read: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve}), "re-issue")},
    {budget, hostCalls: journal});
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {pending: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget();
  const nextJournal = mismatch === "missing" ? new HostCallJournal(hashSource(source), [], undefined, undefined, nextBudget)
    : new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), nextBudget);
  wrapCallerInjectedBindings({read: declareHostOperation(() => Promise.resolve(7), mismatch === "changed" ? "read-side-effect" : "re-issue")},
    {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("pending");
  assert(binding.found);
  await expect(awaitSandboxValue(binding.value, undefined, nextBudget)).rejects.toBeInstanceOf(HostCallResumabilityError);
  finish();
});


it("retains Error argument aliases, descriptors, causes and values at invocation", async () => {
  const source = `{
    const error = new TypeError("bad", {cause: new Error("root")});
    const pending = read(error, error);
    error.message = "changed";
    error.cause.message = "changed cause";
    return pending;
  }`;
  const budget = new Budget();
  const journal = new HostCallJournal(hashSource(source), [], undefined, undefined, budget);
  let finish!: () => void;
  const bindings = {...createBuiltinBindings({budget}), ...wrapCallerInjectedBindings({
    read: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve}), "re-issue")
  }, {budget, hostCalls: journal})};
  const result = await interpret(parseModule(source).body[0]!, {budget, bindings});
  assert(result.ok);
  const wire = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "module", bindings: {pending: result.returnValue}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const nextBudget = new Budget();
  const nextJournal = new HostCallJournal(hashSource(source), journal.snapshot(), undefined, journal.snapshotReplay(), nextBudget);
  const received: unknown[][] = [];
  wrapCallerInjectedBindings({read: declareHostOperation((...args: unknown[]) => {received.push(args); return Promise.resolve(7)}, "re-issue")},
    {budget: nextBudget, hostCalls: nextJournal});
  nextJournal.resumeExecution();
  const restored = restore(JSON.parse(JSON.stringify(wire)), {source, budget: nextBudget, hostCalls: nextJournal});
  const binding = restored.currentScope.lookup("pending");
  assert(binding.found);
  expect(await awaitSandboxValue(binding.value, undefined, nextBudget)).toBe(7);
  expect(received).toHaveLength(1);
  const [error, alias] = received[0] as [Error & {self: Error}, Error];
  expect(error).toBe(alias);
  expect(error).toBeInstanceOf(TypeError);
  expect(error.message).toBe("bad");
  expect(error.cause).toBeInstanceOf(Error);
  expect((error.cause as Error).message).toBe("root");
  expect(Object.getOwnPropertyDescriptor(error, "message")).toEqual({value: "bad", writable: true, enumerable: false, configurable: true});
  finish();
});
