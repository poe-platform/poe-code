import {prepareReplayInputs} from "./snapshot/replay-inputs.js";
import {createSandboxClosure} from "./interp/values.js";
import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it("does not read a completed data binding again when restoring execution", async () => {
  let reads = 0, release!: () => void;
  const pending = new Promise<void>(resolve => {release = resolve;});
  const source = "await wait();return value";
  const bindings = {get value() {reads++; return 7;}, wait: declareHostOperation(() => pending, "re-issue")};
  const first = run(source, {bindings});
  try {
    const snapshot = JSON.parse(await dump(first));
    expect(reads).toBe(1);
    release();
    await first;
    expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 7});
    expect(reads).toBe(1);
  } finally {release(); await first;}
});

it.each(["inherited", "non-enumerable"])("requires restored host bindings to remain own enumerable properties: %s", async kind => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => {release = resolve;});
  const source = "await wait();return f()";
  const wait = declareHostOperation(() => pending, "re-issue");
  const first = run(source, {bindings: {wait, f: () => 7}});
  try {
    const snapshot = JSON.parse(await dump(first));
    release();
    await first;
    const bindings = kind === "inherited" ? Object.assign(Object.create({f: () => 7}), {wait})
      : Object.defineProperty({wait}, "f", {value: () => 7});
    await expect(run(source, {snapshot, bindings})).rejects.toThrow();
  } finally {release(); await first;}
});

it("preserves the original capability path when bindings share a host function", async () => {
  const pending = Promise.withResolvers<void>();
  const shared = () => 7;
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue"), a: shared, b: {f: shared, g: () => 9}};
  const source = "await wait();return [a===b.f,a(),b.g()]";
  const first = run(source, {bindings});
  try {
    const snapshot = JSON.parse(await dump(first));
    pending.resolve();
    await first;
    expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: [true, 7, 9]});
  } finally {pending.resolve(); await first;}
});

it("reads required binding getters in caller property order", async () => {
  const pending = Promise.withResolvers<void>();
  const reads: string[] = [];
  const bindings = {
    wait: declareHostOperation(() => pending.promise, "re-issue"),
    get a() {reads.push("a"); return () => 7;},
    get b() {reads.push("b"); return () => 9;}
  };
  const source = "await wait();return [a(),b()]";
  const first = run(source, {bindings});
  try {
    const snapshot = JSON.parse(await dump(first));
    pending.resolve();
    await first;
    reads.length = 0;
    expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: [7, 9]});
    expect(reads).toEqual(["a", "b"]);
  } finally {pending.resolve(); await first;}
});

it("leaves unreachable input metadata to the existing decoder", async () => {
  const source = "await 0;return a()";
  const bindings = {a: () => 7};
  const task = run(source, {bindings});
  const snapshot = JSON.parse(await dump(task));
  await task;
  snapshot.initialInputs = prepareReplayInputs({bindings: {a: createSandboxClosure({call: () => 7})},
    imports: {}, entryPointArgs: undefined, importMeta: {}}).snapshot;
  snapshot.initialInputs.nodes.push({kind: "capability", id: "not-json", properties: {tag: "undefined"}});
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 7});
});


it.each([
  {sourceType: undefined, heapOnly: false},
  {sourceType: undefined, heapOnly: true},
  {sourceType: "module" as const, heapOnly: false},
  {sourceType: "module" as const, heapOnly: true}
])("preserves a checkpoint when restoring exceeds the new budget ($sourceType, heapOnly=$heapOnly)", async ({sourceType, heapOnly}) => {
  const pending = Promise.withResolvers<void>();
  let reads = 0, calls = 0, marks = 0;
  const bindings = {
    get value() {reads++; return heapOnly ? 7 : "x".repeat(5000);},
    mark: () => {marks++;},
    wait: declareHostOperation(() => {calls++; return pending.promise;}, "re-issue")
  };
  const source = `mark(); const saved = ${heapOnly ? '"x".repeat(5000)' : "value"}; await wait(); ${sourceType === "module" ? "export const result=" : "return "}saved.length`;
  const expected = {ok: true, returnValue: sourceType === "module" ? {result: 5000} : 5000};
  const first = run(source, {sourceType, bindings});
  try {
    const snapshot = JSON.parse(await dump(first));
    pending.resolve();
    expect(await first).toMatchObject(expected);
    for (let cycle = 0; cycle < 2; cycle++) {
      const writes: unknown[] = [];
      const retry = run(source, {sourceType, bindings, snapshot, budget: new Budget({dataSize: 2000}),
        snapshotBackend: {async read() {return undefined;}, async write(value) {writes.push(value);}, async remove() {}}, snapshotIntervalMs: 0});
      await expect(retry).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
      const retained = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
      expect(retained).toEqual(snapshot);
      expect(writes).toEqual([snapshot]);
      await expect(dump(retry, {onFailure: "throw"})).rejects.toMatchObject({code: "budgetExceeded"});
      expect(reads).toBe(1);
      expect(calls).toBe(1 + cycle);
      expect(marks).toBe(1);
      expect(await run(source, {sourceType, bindings, snapshot: retained, budget: new Budget({dataSize: 100000})}))
        .toMatchObject(expected);
      expect(reads).toBe(1);
      expect(marks).toBe(1);
    }
  } finally {pending.resolve(); await first;}
});

it.each([0, 1, 10])("retains a checkpoint when source reconstruction exceeds dataSize=%s", async dataSize => {
  const pending = Promise.withResolvers<void>();
  const bindings = {wait: declareHostOperation(() => pending.promise, "re-issue")};
  const source = 'const value=/abc/g; await wait(); return value.source';
  const first = run(source, {bindings});
  try {
    const snapshot = JSON.parse(await dump(first));
    pending.resolve();
    await first;
    const retry = run(source, {bindings, snapshot, budget: new Budget({dataSize})});
    await expect(retry).rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
    const retained = JSON.parse(await dump(retry, {onFailure: "checkpoint"}));
    expect(retained).toEqual(snapshot);
    expect(await run(source, {bindings, snapshot: retained})).toMatchObject({ok: true, returnValue: "abc"});
  } finally {pending.resolve(); await first;}
});

it.each(["source", "version"])("does not retain a checkpoint rejected for its %s", async kind => {
  const source = "return 7";
  const snapshot = JSON.parse(await dump(await run(source)));
  if (kind === "version") snapshot.version = -1;
  const retry = run(kind === "source" ? "return 8" : source, {snapshot});
  const error = await retry.catch(error => error);
  expect(error).toBeInstanceOf(Error);
  await expect(dump(retry, {onFailure: "checkpoint"})).rejects.toBe(error);
});
