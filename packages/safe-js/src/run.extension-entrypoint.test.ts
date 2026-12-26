import {expect, it, vi} from "vitest";
import {defineExtension, run} from "./core.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";
import {Budget} from "./interp/budget.js";

it("copies extension entry arguments before top-level execution yields", async () => {
  const input = {value: "before"};
  const result = run("await Promise.resolve(); export default (a, b) => [a === b, a.value];", {
    extensions: [], entryPointArgs: [input, input]
  });
  input.value = "after";
  expect(await result).toMatchObject({ok: true, returnValue: [true, "before"]});
});

it.each(["top-level", "entry-point"])("restores original arguments and completed work at %s", async boundary => {
  const log = vi.fn();
  const source = `console.log("top"); ${boundary === "top-level" ? "await wait();" : ""}
    export default async (a, b) => {
      console.log("entry"); a.value++;
      ${boundary === "entry-point" ? "await wait();" : ""}
      return [a === b, a.value];
    };`;
  let snapshot;
  for (let cycle = 0; cycle < 2; cycle++) {
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const controller = new AbortController();
    const extension = defineExtension({manifest: {version: 1, name: "wait", globals: ["wait"]},
      setup: () => ({globals: {wait: declareHostOperation(() => {
        entered(); return new Promise<void>(() => {});
      }, "re-issue")}})
    });
    const input = {value: cycle === 0 ? 1 : 100};
    const pending = run(source, {extensions: [extension], entryPointArgs: [input, input], snapshot,
      signal: controller.signal, sink: {log, error: vi.fn()}});
    void pending.catch(() => undefined);
    try {
      await Promise.race([ready, pending.then(result => {throw result;})]);
      snapshot = JSON.parse(await dump(pending));
    } finally {controller.abort(); await pending.catch(() => undefined);}
  }
  const extension = defineExtension({manifest: {version: 1, name: "wait", globals: ["wait"]},
    setup: () => ({globals: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}})
  });
  const finished = run(source, {snapshot, extensions: [extension], sink: {log, error: vi.fn()}});
  expect(await finished).toMatchObject({ok: true, returnValue: [true, 2]});
  const completed = JSON.parse(await dump(finished));
  expect(await run(source, {snapshot: completed, extensions: [extension], sink: {log, error: vi.fn()}}))
    .toMatchObject({ok: true, returnValue: [true, 2]});
  expect(log.mock.calls).toEqual([["top"], ["entry"]]);
});

it.each([
  ["return 1;", "does not export a default function"],
  ["export default 42;", "must be callable"]
])("reports entry-point errors with the filename: %s", async (source, message) => {
  await expect(run(source, {extensions: [], entryPointArgs: [], filename: "entry.js"}))
    .rejects.toThrow(message);
  await expect(run(source, {extensions: [], entryPointArgs: [], filename: "entry.js"}))
    .rejects.toThrow("entry.js");
});

it("advances from top-level recovery through successive entry-point suspensions", async () => {
  const log = vi.fn();
  const source = `console.log("top"); await wait(0);
    export default async (a) => {
      console.log("entry"); a.value++;
      await wait(1); a.value++;
      await wait(2); return a.value;
    };`;
  let snapshot;
  for (let pauseAt = 0; pauseAt < 4; pauseAt++) {
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const controller = new AbortController();
    const extension = defineExtension({manifest: {version: 1, name: "wait", globals: ["wait"]},
      setup: () => ({globals: {wait: declareHostOperation((step: number) => {
        if (step !== pauseAt) return Promise.resolve();
        entered(); return new Promise<void>(() => {});
      }, "re-issue")}})
    });
    const pending = run(source, {extensions: [extension], snapshot,
      ...(pauseAt === 0 ? {entryPointArgs: [{value: 1}]} : {}),
      signal: controller.signal, sink: {log, error: vi.fn()}});
    void pending.catch(() => undefined);
    try {
      if (pauseAt < 3) await Promise.race([ready, pending.then(result => {throw result;})]);
      else expect(await pending).toMatchObject({ok: true, returnValue: 3});
      snapshot = JSON.parse(await dump(pending));
    } finally {controller.abort(); await pending.catch(() => undefined);}
  }
  expect(log.mock.calls).toEqual([["top"], ["entry"]]);
});

it("keeps source-module entry arguments unsupported", async () => {
  await expect(run("export default () => 42;", {sourceType: "module", extensions: [], entryPointArgs: []}))
    .rejects.toThrow("Source modules do not support entryPointArgs.");
});

it("keeps not-yet-bound entry arguments in restored data accounting", async () => {
  const source = "await wait(); export default arg => arg.length;";
  let snapshot;
  for (let cycle = 0; cycle < 2; cycle++) {
    const budget = new Budget();
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered = resolve;});
    const controller = new AbortController();
    const pending = run(source, {extensions: [], budget, snapshot,
      ...(cycle === 0 ? {entryPointArgs: ["x".repeat(20000)]} : {}),
      bindings: {wait: declareHostOperation(() => {entered(); return new Promise<void>(() => {});}, "re-issue")},
      signal: controller.signal});
    void pending.catch(() => undefined);
    try {
      await Promise.race([ready, pending.then(result => {throw result;})]);
      await pending.pause();
      expect(budget.currentDataSize).toBeGreaterThanOrEqual(20000);
      snapshot = JSON.parse(await dump(pending));
    } finally {controller.abort(); await pending.catch(() => undefined);}
  }
});

it("surfaces a guest throw in an extension entry point", async () => {
  await expect(run('export default () => {throw new TypeError("entry failure")};', {extensions: [], entryPointArgs: []}))
    .rejects.toMatchObject({name: "TypeError", message: "entry failure"});
});

it("rejects oversized extension entry arguments", async () => {
  await expect(run("export default () => 1;", {extensions: [], entryPointArgs: ["x".repeat(20000)],
    budget: new Budget({dataSize: 10000})})).rejects.toMatchObject({budget: "dataSize"});
});
