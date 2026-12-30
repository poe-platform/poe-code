import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it("retains completed module input reads when a later namespace copy exhausts its budget", async () => {
  const reads: string[] = [];
  const first = {value: 7};
  const second = {large: "x".repeat(256)};
  const source = 'import {first} from "one";import {second} from "two";return [first.value,second.large.length]';
  const modules = {
    one: {get first() {reads.push("first"); return first;}},
    two: {get second() {reads.push("second"); return second;}}
  };
  const original = run(source, {modules, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === first ? "first" : "second", resolve: id => id === "first" ? first : second}});
  await expect(original).rejects.toMatchObject({budget: "stringLength"});
  expect(reads).toEqual(["first", "second"]);
  const snapshot = JSON.parse(await dump(original, {onFailure: "checkpoint"}));
  first.value = 99;
  second.large = "changed";
  expect(await run(source, {snapshot, modules: {
    one: {get first(): typeof first {throw new Error("Repeated first export getter");}},
    two: {get second(): typeof second {throw new Error("Repeated second export getter");}}
  }, hostInputIdentity: {id: value => value === first ? "first" : "second", resolve: id => id === "first" ? first : second}}))
    .toMatchObject({ok: true, returnValue: [7, 256]});
  expect(reads).toEqual(["first", "second"]);
});

it.each([false, true])("reconnects completed module functions without repeating metadata reads (map=%s)", async map => {
  const fn = (_a: unknown, _b: unknown) => 7;
  const blocker = {large: "x".repeat(256)};
  const source = 'import {fn} from "one";import {blocker} from "two";return [fn(),fn.length,blocker.large.length]';
  const modules = map ? new Map([["one", new Map([["fn", fn]])], ["two", new Map([["blocker", blocker]])]]) : {one: {fn}, two: {blocker}};
  const first = run(source, {modules, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === blocker ? "blocker" : "fn", resolve: id => id === "blocker" ? blocker : fn}});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  for (let cycle = 0; cycle < 2; cycle++) {
    const replacement = () => 9;
    Object.defineProperty(replacement, "length", {get() {throw new Error("Repeated function metadata");}});
    const resumed = run(source, {snapshot, budget: new Budget({stringLength: cycle === 0 ? 128 : 1024}),
      hostInputIdentity: {id: value => value === blocker ? "blocker" : "fn", resolve: id => id === "blocker" ? blocker : replacement}});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [9, 2, 256]});
  }
});

it("preserves Promise aliases across completed and unfinished module copies", async () => {
  const promise = new Promise<number>(() => {});
  const data = {large: "x".repeat(256), promise};
  const source = 'import {promise} from "one";import {data} from "two";return [promise===data.promise,await promise,await data.promise]';
  const first = run(source, {modules: {one: {promise}, two: {data}}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === data ? "data" : "promise", resolve: id => id === "data" ? data : promise}});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const replacement = new Promise<number>(() => {});
  const newData = {large: "changed", promise: replacement};
  expect(await run(source, {snapshot,
    hostInputIdentity: {id: value => value === newData ? "data" : "promise", resolve: id => id === "data" ? newData : replacement},
    hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 7}})}))
    .toMatchObject({ok: true, returnValue: [true, 7, 7]});
});

it("retains the binding and metadata stages and the original namespace identity", async () => {
  const input = {value: 7};
  const blocker = {large: "x".repeat(256)};
  const source = 'import * as a from "one";import {blocker} from "two";import * as b from "one";return [bound,import.meta.tag,a===b,a.input.value]';
  const first = run(source, {bindings: {bound: 11}, importMeta: {tag: 13}, modules: {one: {input}, two: {blocker}},
    budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === input ? "input" : "blocker", resolve: id => id === "input" ? input : blocker}});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  input.value = 99;
  expect(await run(source, {snapshot,
    hostInputIdentity: {id: value => value === input ? "input" : "blocker", resolve: id => id === "input" ? input : blocker}}))
    .toMatchObject({ok: true, returnValue: [11, 13, true, 7]});
});

it("checkpoints primitive module inputs without requesting identities for internal records", async () => {
  const source = 'import {value} from "input";return value.length';
  const task = run(source, {modules: {input: {value: "x".repeat(256)}}, budget: new Budget({stringLength: 128})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: 256});
});

it("can checkpoint an operation called after module preparation was restored", async () => {
  const pending = Promise.withResolvers<number>();
  const fn = declareHostOperation(() => pending.promise, "re-issue");
  const source = 'import {fn} from "one";import {blocker} from "two";return await fn(blocker.length)';
  const initial = run(source, {modules: {one: {fn}, two: {blocker: "x".repeat(256)}},
    budget: new Budget({stringLength: 128}), hostInputIdentity: {id: () => "fn", resolve: () => fn}});
  await expect(initial).rejects.toMatchObject({budget: "stringLength"});
  const prepared = JSON.parse(await dump(initial, {onFailure: "checkpoint"}));
  const resumed = run(source, {snapshot: prepared, hostInputIdentity: {id: () => "fn", resolve: () => fn}});
  let snapshot;
  try {snapshot = JSON.parse(await dump(resumed));}
  finally {pending.resolve(7); await resumed;}
  expect(await run(source, {snapshot, modules: {one: {fn: declareHostOperation(() => 9, "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: 9});
});
