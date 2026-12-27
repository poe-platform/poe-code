import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each(["Int32Array", "BigInt64Array"].flatMap(type => [1, 2].map(count => ({type, count}))))(
"retains $count atomic notification(s) in $type before checkpointing", async ({type, count}) => {
  const source = `
    const view = new ${type}(new SharedArrayBuffer(8));
    const events = [];
    const first = Atomics.waitAsync(view, 0, ${type === "BigInt64Array" ? "0n" : "0"});
    const second = Atomics.waitAsync(view, 0, ${type === "BigInt64Array" ? "0n" : "0"});
    first.value.then(() => events.push("first"));
    second.value.then(() => events.push("second"));
    const counts = [Atomics.notify(view, 0, ${count})];
    events.push("notified");
    await gate();
    counts.push(Atomics.notify(view, 0));
    return [counts, await first.value, await second.value, events];
  `;
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {gate: declareHostOperation(() => {
    entered.resolve(); return gate.promise;
  }, "re-issue")}});
  let snapshot;
  try {
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Missing checkpoint");})]);
    snapshot = JSON.parse(await dump(execution));
  } finally {
    gate.resolve();
    expect(await execution).toMatchObject({ok: true, returnValue: [[count, 2 - count], "ok", "ok", ["notified", "first", "second"]]});
  }
  expect(Object.values(snapshot.heap).filter((node: any) => node.kind === "pending-promise" && node.atomicWait !== undefined)).toHaveLength(2 - count);
  for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot, bindings: {gate: declareHostOperation(async () => undefined, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: [[count, 2 - count], "ok", "ok", ["notified", "first", "second"]]});
});

it("preserves native external waiters ahead of the run's own waiter", async () => {
  let external!: Promise<string>;
  const result = await run(`
    const view = new Int32Array(new SharedArrayBuffer(4));
    register(view);
    const own = Atomics.waitAsync(view, 0, 0);
    const counts = [Atomics.notify(view, 0, 1), Atomics.notify(view, 0, 1)];
    return [counts, await own.value];
  `, {bindings: {register(view: Int32Array) {
    const wait = Atomics.waitAsync(view, 0, 0);
    if (!wait.async) throw new Error("Expected an external waiter");
    external = wait.value;
  }}});
  expect(result).toMatchObject({ok: true, returnValue: [[1, 1], "ok"]});
  expect(await external).toBe("ok");
});

it.each(["Int32Array", "BigInt64Array"].flatMap(type => ["wait", "notify"].flatMap(operation =>
  ["buffer", "byteOffset", "BYTES_PER_ELEMENT"].map(property => ({type, operation, property}))))) (
"uses typed array storage for $operation with shadowed $type.$property", async ({type, operation, property}) => {
  const result = await run(`
    const bytes = ${type}.BYTES_PER_ELEMENT;
    const buffer = new SharedArrayBuffer(32), other = new SharedArrayBuffer(32);
    const clean = new ${type}(buffer, bytes, 2), view = new ${type}(buffer, bytes, 2);
    Object.defineProperty(view, ${JSON.stringify(property)}, {value: ${property === "buffer" ? "other" : "0"}});
    const wait = Atomics.waitAsync(${operation === "wait" ? "view" : "clean"}, 1, ${type === "BigInt64Array" ? "0n" : "0"});
    const count = Atomics.notify(${operation === "notify" ? "view" : "clean"}, 1, 1);
    for (let i = 0; i < 32 / bytes; i++) {
      Atomics.notify(new ${type}(buffer), i);
      Atomics.notify(new ${type}(other), i);
    }
    return [wait.async, count, await wait.value];
  `);
  expect(result).toMatchObject({ok: true, returnValue: [true, 1, "ok"]});
});
