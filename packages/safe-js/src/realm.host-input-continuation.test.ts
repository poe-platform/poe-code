import {expect, it} from "vitest";
import {Budget, createRealm, defineExtension, dump, run} from "./index.js";

it.each(["realm", "extension"])("continues %s input copying with saved aliases and binding reads", async mode => {
  const source = "return [first === later, first.value, blocker.length, extra]";
  const shared = {value: 7};
  const reads: string[] = [];
  const extension = defineExtension({manifest: {version: 1, name: "inputs", globals: ["extra"]}, setup: () => ({globals: {extra: 11}})});
  const options = {bindings: {
    get first() {reads.push("first"); return shared;},
    get blocker() {reads.push("blocker"); return "x".repeat(256);},
    get later() {reads.push("original-later"); return shared;}
  }, extensions: [extension], hostInputIdentity: {id: () => "shared", resolve: () => shared}, budget: new Budget({stringLength: 128})};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  const task = realm === undefined ? run(source, options) : realm.evaluate(source);
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(realm ?? task, {onFailure: "checkpoint"}));
  await realm?.close();
  expect(reads).toEqual(["first", "blocker"]);
  const replacement = {value: 99};
  const resumedOptions = {snapshot, bindings: {
    get first() {throw new Error("Repeated first");},
    get blocker() {throw new Error("Repeated blocker");},
    get later() {reads.push("later"); return replacement;}
  }, extensions: [extension], hostInputIdentity: {id: () => "shared", resolve: () => replacement}};
  const resumed = mode === "realm" ? createRealm(resumedOptions) : undefined;
  try {
    expect(await (resumed === undefined ? run(source, resumedOptions) : resumed.evaluate(source)))
      .toMatchObject({ok: true, returnValue: [true, 7, 256, 11]});
  } finally {await resumed?.close();}
  expect(reads).toEqual(["first", "blocker", "later"]);
});

it.each(["function", "buffer"])("reconnects completed %s inputs in an extension run", async kind => {
  const original = kind === "function" ? (_a: unknown, _b: unknown) => 7 : new ArrayBuffer(8);
  if (original instanceof ArrayBuffer) new Uint8Array(original)[0] = 7;
  const source = `return [first === later, ${kind === "function" ? "first(), first.length" : "new Uint8Array(first)[0]"}, blocker.length]`;
  const task = run(source, {extensions: [], bindings: {first: original, blocker: "x".repeat(256), later: original},
    hostInputIdentity: {id: () => "first", resolve: () => original}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const replacement = kind === "function" ? () => 9 : new ArrayBuffer(8);
  if (replacement instanceof ArrayBuffer) new Uint8Array(replacement)[0] = 99;
  if (typeof replacement === "function") Object.defineProperty(replacement, "length", {get() {throw new Error("Repeated function metadata");}});
  for (let cycle = 0; cycle < 2; cycle++) {
    const resumed = run(source, {snapshot, extensions: [], bindings: {later: replacement},
      hostInputIdentity: {id: () => "first", resolve: () => replacement}, budget: new Budget({stringLength: cycle === 0 ? 128 : 1024})});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({code: "budgetExceeded"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: kind === "function" ? [true, 9, 2, 256] : [true, 7, 256]});
  }
});

it.each(["realm", "extension"])("does not reread completed data bindings when restoring %s execution", async mode => {
  const source = "return first.value";
  let reads = 0;
  const bindings = {get first() {reads++; return {value: 7};}};
  const original = mode === "realm" ? createRealm({bindings}) : undefined;
  const task = original === undefined ? run(source, {bindings, extensions: []}) : original.evaluate(source);
  expect(await task).toMatchObject({ok: true, returnValue: 7});
  const snapshot = JSON.parse(await dump(original ?? task));
  await original?.close();
  const restoredBindings = {get first(): {value: number} {throw new Error("Repeated completed input");}};
  const resumed = mode === "realm" ? createRealm({bindings: restoredBindings, snapshot}) : undefined;
  try {
    expect(await (resumed === undefined ? run(source, {bindings: restoredBindings, snapshot, extensions: []}) : resumed.evaluate(source)))
      .toMatchObject({ok: true, returnValue: 7});
  } finally {await resumed?.close();}
  expect(reads).toBe(1);
});

it.each([false, true])("retains completed entry data when a later binding copy exhausts its budget (promise=%s)", async promise => {
  const input = {value: 7};
  let reads = 0;
  const value = promise ? Promise.resolve(input) : input;
  const args = [value];
  Object.defineProperty(args, "0", {get() {reads++; return value;}});
  const source = "export default async arg => (await arg).value";
  const task = run(source, {extensions: [], entryPointArgs: args, bindings: {large: "x".repeat(256)},
    budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  input.value = 99;
  const hostCallResumeProvider = request => ({...request, outcome: {status: "fulfilled" as const, value: {value: 7}}});
  const repeated = run(source, {extensions: [], snapshot, budget: new Budget({stringLength: 128}), hostCallResumeProvider});
  await expect(repeated).rejects.toMatchObject({budget: "stringLength"});
  snapshot = JSON.parse(await dump(repeated, {onFailure: "checkpoint"}));
  expect(await run(source, {extensions: [], snapshot, hostCallResumeProvider})).toMatchObject({ok: true, returnValue: 7});
  expect(reads).toBe(1);
});
