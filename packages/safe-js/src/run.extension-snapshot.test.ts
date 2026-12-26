import {expect, it, vi} from "vitest";
import {defineExtension, run} from "./core.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([false, true])("restores an extension run without repeating completed guest code (pause=%s)", async pause => {
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const log = vi.fn();
  const controller = new AbortController();
  const extension = defineExtension({
    manifest: {version: 1, name: "wait", globals: ["wait"]},
    setup: () => ({globals: {wait: declareHostOperation(() => {
      entered(); return new Promise<number>(() => {});
    }, "re-issue")}})
  });
  const source = 'console.log("once"); const value = {n: 1}; const alias = value; await wait(); value.n++; return [value === alias, value.n];';
  const original = run(source, {extensions: [extension], signal: controller.signal, sink: {log, error: vi.fn()}});
  void original.catch(() => undefined);
  let snapshot;
  try {
    await Promise.race([ready, original.then(result => {throw result;})]);
    if (pause) await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {controller.abort(); await original.catch(() => undefined);}
  if (pause) {
    ready = new Promise<void>(resolve => {entered = resolve;});
    const controller = new AbortController();
    const resumed = run(source, {snapshot, extensions: [extension], signal: controller.signal, sink: {log, error: vi.fn()}});
    void resumed.catch(() => undefined);
    try {
      await Promise.race([ready, resumed.then(result => {throw result;})]);
      await resumed.pause();
      snapshot = JSON.parse(await dump(resumed));
    } finally {controller.abort(); await resumed.catch(() => undefined);}
  }
  const restoredExtension = defineExtension({
    manifest: extension.manifest,
    setup: () => ({globals: {wait: declareHostOperation(() => Promise.resolve(7), "re-issue")}})
  });
  expect(await run(source, {snapshot, extensions: [restoredExtension], sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: [true, 2]});
  expect(log).toHaveBeenCalledExactlyOnceWith("once");
});

it("restores source modules using extension bindings", async () => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const log = vi.fn();
  const controller = new AbortController();
  const extension = defineExtension({manifest: {version: 1, name: "wait", globals: ["wait"]},
    setup: () => ({globals: {wait: declareHostOperation(() => {
      entered(); return new Promise<number>(() => {});
    }, "re-issue")}})
  });
  const source = 'console.log("once"); export const answer = await wait();';
  const original = run(source, {sourceType: "module", filename: "a.js", extensions: [extension], signal: controller.signal, sink: {log, error: vi.fn()}});
  void original.catch(() => undefined);
  let snapshot;
  try {
    await Promise.race([ready, original.then(result => {throw result;})]);
    snapshot = JSON.parse(await dump(original));
  } finally {controller.abort(); await original.catch(() => undefined);}
  const restoredExtension = defineExtension({manifest: extension.manifest,
    setup: () => ({globals: {wait: declareHostOperation(() => Promise.resolve(7), "re-issue")}})
  });
  const restored = run(source, {sourceType: "module", filename: "b.js", snapshot, extensions: [restoredExtension], sink: {log, error: vi.fn()}});
  expect(await restored).toMatchObject({ok: true, returnValue: {answer: 7}});
  const completed = JSON.parse(await dump(restored));
  expect(await run(source, {sourceType: "module", filename: "c.js", snapshot: completed, extensions: [restoredExtension], sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: {answer: 7}});
  expect(log).toHaveBeenCalledExactlyOnceWith("once");
});

it("joins asynchronous cleanup before publishing a completed snapshot", async () => {
  let entered!: () => void;
  let finish!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const cleanup = new Promise<void>(resolve => {finish = resolve;});
  const extension = defineExtension({manifest: {version: 1, name: "cleanup"}, setup(context) {
    context.onCleanup(async () => {entered(); await cleanup; throw new Error("cleanup failed");});
    return {};
  }});
  const original = run("return 42;", {extensions: [extension]});
  void original.catch(() => undefined);
  await ready;
  const captured = dump(original);
  void captured.catch(() => undefined);
  finish();
  await expect(original).rejects.toThrow("Realm cleanup failed");
  await expect(captured).rejects.toThrow("Realm cleanup failed");
});

it("does not report a successful completed snapshot when extension cleanup fails", async () => {
  const error = new Error("cleanup failed");
  const extension = defineExtension({manifest: {version: 1, name: "cleanup"}, setup(context) {
    context.onCleanup(() => {throw error;});
    return {};
  }});
  const original = run("return 42;", {extensions: [extension]});
  await expect(original).rejects.toThrow("Realm cleanup failed");
  await expect(dump(original)).rejects.toThrow("Realm cleanup failed");
});

it("captures completed extension runs and preserves their return value", async () => {
  const log = vi.fn();
  const extension = defineExtension({manifest: {version: 1, name: "empty"}, setup: () => ({})});
  const source = 'console.log("once"); return {answer: 42};';
  const original = run(source, {extensions: [extension], sink: {log, error: vi.fn()}});
  expect(await original).toMatchObject({ok: true, returnValue: {answer: 42}});
  const snapshot = JSON.parse(await dump(original));
  expect(await run(source, {snapshot, extensions: [extension], sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: {answer: 42}});
  expect(log).toHaveBeenCalledExactlyOnceWith("once");
  await expect(run('return "changed";', {snapshot, extensions: [extension]})).rejects.toThrow("source changed");
});

it("preserves an unsuccessful result instead of throwing during restore", async () => {
  const log = vi.fn();
  const source = 'console.log("once"); return missing;';
  const original = run(source, {extensions: [], sink: {log, error: vi.fn()}});
  expect(await original).toMatchObject({ok: false, error: {code: "UNBOUND_IDENTIFIER"}});
  const snapshot = JSON.parse(await dump(original));
  expect(await run(source, {snapshot, extensions: [], sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: false, error: {code: "UNBOUND_IDENTIFIER"}});
  expect(log).toHaveBeenCalledExactlyOnceWith("once");
});
