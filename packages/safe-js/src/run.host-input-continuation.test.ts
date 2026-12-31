import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it("retains completed binding getters across an input allocation checkpoint", async () => {
  const reads: string[] = [];
  const source = "return [first, second, third]";
  const bindings = {
    get first() {reads.push("first"); return 7;},
    get second() {reads.push("second"); return "x".repeat(256);},
    get third() {reads.push("third"); return 9;}
  };
  const first = run(source, {bindings, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({code: "budgetExceeded", budget: "stringLength"});
  expect(reads).toEqual(["first", "second"]);
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  expect(await run(source, {bindings, snapshot})).toMatchObject({ok: true, returnValue: [7, "x".repeat(256), 9]});
  expect(reads).toEqual(["first", "second", "third"]);
});

it("does not reread a binding getter when a nested copy exceeds its allocation budget", async () => {
  const reads: string[] = [];
  const source = "return [input.before, input.nested.length, after]";
  const input = {before: 7, nested: [1, 2]};
  const hostInputIdentity = {
    id(value: object) {return value === input ? "input" : "nested";},
    resolve(id: string) {return id === "input" ? input : input.nested;}
  };
  const bindings = {
    get input() {reads.push("input"); return input;},
    get after() {reads.push("after"); return 9;}
  };
  const first = run(source, {bindings, hostInputIdentity, budget: new Budget({arrayLength: 1})});
  await expect(first).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength"});
  expect(reads).toEqual(["input"]);
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  input.before = 99;
  expect(await run(source, {bindings, snapshot, hostInputIdentity})).toMatchObject({ok: true, returnValue: [7, 2, 9]});
  expect(reads).toEqual(["input", "after"]);
});

it("reconnects a later getter to a previously copied host object in a new host graph", async () => {
  const source = "return [first === later, later.value, blocker.length]";
  const shared = {value: 7};
  const reads: string[] = [];
  const first = run(source, {
    bindings: {
      get first() {reads.push("first"); return shared;},
      get blocker() {reads.push("blocker"); return "x".repeat(256);},
      get later() {reads.push("original-later"); return shared;}
    },
    hostInputIdentity: {id: () => "shared", resolve: () => shared},
    budget: new Budget({stringLength: 128})
  });
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++) {
    const replacement = {value: 99};
    const resumed = run(source, {snapshot, budget: new Budget({stringLength: cycle === 0 ? 128 : 1024}),
      bindings: {
        get first() {throw new Error("Repeated first getter");},
        get blocker() {throw new Error("Repeated blocker getter");},
        get later() {reads.push("later"); return replacement;}
      }, hostInputIdentity: {id: () => "shared", resolve: () => replacement}});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({code: "budgetExceeded"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [true, 7, 256]});
  }
  expect(reads).toEqual(["first", "blocker", "later"]);
});

it("retains an observed property value while reconnecting the containing host object", async () => {
  const source = "return [input.first, input.large.length, input.last]";
  const original = {first: 7, large: "x".repeat(256), last: 9};
  const first = run(source, {bindings: {input: original},
    hostInputIdentity: {id: () => "input", resolve: () => original}, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const changed = {first: 99, large: "changed", last: 99};
  expect(await run(source, {snapshot, hostInputIdentity: {id: () => "input", resolve: () => changed}}))
    .toMatchObject({ok: true, returnValue: [7, 256, 9]});
});

it.each(["array", "object"])("retains symbols and cycles in a partial %s input", async kind => {
  const key = Symbol("key");
  const input: Record<string | symbol, unknown> | unknown[] = kind === "array" ? [] : {};
  Object.assign(input, {self: input, [key]: 7, large: "x".repeat(256)});
  const source = "return [input.self === input, input[Object.getOwnPropertySymbols(input)[0]], input.large.length]";
  const first = run(source, {bindings: {input: input as never},
    hostInputIdentity: {id: value => value === input ? "input" : "key", resolve: id => id === "input" ? input : key}, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot, hostInputIdentity: {id: value => value === input ? "input" : "key", resolve: id => id === "input" ? input : key}}))
    .toMatchObject({ok: true, returnValue: [true, 7, 256]});
});

it("requires explicit host identities instead of silently losing aliases", async () => {
  const task = run("return input", {bindings: {input: {large: "x".repeat(256)}}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  await expect(dump(task, {onFailure: "checkpoint"})).rejects.toThrow("requires hostInputIdentity");
});

it("reconnects an already imported function without rereading its binding or metadata", async () => {
  const original = (_a: unknown, _b: unknown) => 7;
  const source = "return [fn(), fn.length, fn === alias]";
  const first = run(source, {bindings: {fn: original, blocker: "x".repeat(256), alias: original},
    hostInputIdentity: {id: () => "fn", resolve: () => original}, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const replacement = () => 9;
  let resolutions = 0;
  Object.defineProperty(replacement, "length", {get() {throw new Error("Reread completed function metadata");}});
  expect(await run(source, {snapshot, bindings: {
    get fn() {throw new Error("Reread completed function binding");}, alias: replacement
  }, hostInputIdentity: {id: () => "fn", resolve: () => {resolutions++; return replacement;}}}))
    .toMatchObject({ok: true, returnValue: [9, 2, true]});
  expect(resolutions).toBe(1);
});
