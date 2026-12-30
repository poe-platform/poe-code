import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it("keeps completed bindings and metadata across repeated import.meta copy failures", async () => {
  let reads = 0;
  const metadata = {before: 7, large: "x".repeat(256)};
  const source = "return [input, import.meta.before, import.meta.large.length]";
  const original = run(source, {bindings: {get input() {reads++; return 11;}}, importMeta: metadata,
    hostInputIdentity: {id: () => "metadata", resolve: () => metadata}, budget: new Budget({stringLength: 128})});
  await expect(original).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(original, {onFailure: "checkpoint"}));
  metadata.before = 99;
  metadata.large = "changed";
  for (let cycle = 0; cycle < 2; cycle++) {
    const resumed = run(source, {snapshot, budget: new Budget({stringLength: cycle === 0 ? 128 : 1024}),
      bindings: {get input(): number {throw new Error("Repeated binding getter");}},
      hostInputIdentity: {id: () => "metadata", resolve: () => metadata}});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [11, 7, 256]});
  }
  expect(reads).toBe(1);
});

it("reconnects an earlier function without repeating its binding read during metadata recovery", async () => {
  const originalFunction = (_a: unknown, _b: unknown) => 7;
  const metadata = {large: "x".repeat(256)};
  const source = "return [fn(),fn.length,import.meta.large.length]";
  const original = run(source, {bindings: {fn: originalFunction}, importMeta: metadata,
    hostInputIdentity: {id: value => value === metadata ? "meta" : "fn", resolve: id => id === "meta" ? metadata : originalFunction},
    budget: new Budget({stringLength: 128})});
  await expect(original).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(original, {onFailure: "checkpoint"}));
  const fn = () => 9;
  Object.defineProperty(fn, "length", {get() {throw new Error("Repeated function metadata");}});
  expect(await run(source, {snapshot, bindings: {get fn(): typeof fn {throw new Error("Repeated binding");}},
    hostInputIdentity: {id: value => value === metadata ? "meta" : "fn", resolve: id => id === "meta" ? metadata : fn}}))
    .toMatchObject({ok: true, returnValue: [9, 2, 256]});
});

it("preserves a native Promise shared by bindings and unfinished metadata", async () => {
  const input = new Promise<number>(() => {});
  const metadata = {large: "x".repeat(256), input};
  const source = "return [input === import.meta.input,await input,await import.meta.input]";
  const original = run(source, {bindings: {input}, importMeta: metadata,
    hostInputIdentity: {id: value => value === metadata ? "meta" : "promise", resolve: id => id === "meta" ? metadata : input},
    budget: new Budget({stringLength: 128})});
  await expect(original).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(original, {onFailure: "checkpoint"}));
  const replacement = new Promise<number>(() => {});
  const newMetadata = {large: "changed", input: replacement};
  expect(await run(source, {snapshot,
    hostInputIdentity: {id: value => value === newMetadata ? "meta" : "promise", resolve: id => id === "meta" ? newMetadata : replacement},
    hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 7}})}))
    .toMatchObject({ok: true, returnValue: [true, 7, 7]});
});

it("keeps independent object copies in bindings and metadata during restoration", async () => {
  const input = {value: 7};
  const metadata = {large: "x".repeat(256), input};
  const source = "return [input === import.meta.input,input.value,import.meta.input.value]";
  const original = run(source, {bindings: {input}, importMeta: metadata,
    hostInputIdentity: {id: value => value === metadata ? "meta" : "input", resolve: id => id === "meta" ? metadata : input},
    budget: new Budget({stringLength: 128})});
  await expect(original).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(original, {onFailure: "checkpoint"}));
  const replacement = {value: 99};
  const newMetadata = {large: "changed", input: replacement};
  expect(await run(source, {snapshot,
    hostInputIdentity: {id: value => value === newMetadata ? "meta" : "input", resolve: id => id === "meta" ? newMetadata : replacement}}))
    .toMatchObject({ok: true, returnValue: [false, 7, 99]});
});

it("rejects a native function supplied as import metadata without calling it", async () => {
  let calls = 0;
  const metadata = () => {calls++; return 7;};
  await expect(run("return import.meta", {importMeta: metadata as unknown as Record<string, unknown>})).rejects.toThrow(/function/);
  expect(calls).toBe(0);
});
