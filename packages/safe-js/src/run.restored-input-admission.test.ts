import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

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
  snapshot.initialInputs.nodes.push({kind: "capability", id: "not-json", properties: {tag: "undefined"}});
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 7});
});
