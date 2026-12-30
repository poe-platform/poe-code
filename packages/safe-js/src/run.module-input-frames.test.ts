import {expect, it} from "vitest";
import {Budget, createRealm, dump, run} from "./index.js";

it.each(["run", "module", "extension", "realm"])("retains module copying inside a live %s frame", async mode => {
  let calls = 0;
  const mark = () => {calls++;};
  const input = {before: 7, large: "x".repeat(256)};
  const source = `mark();const {input}=await import("inputs");${mode === "module" ? "export const value=" : "return "}input.before;`;
  const options = {bindings: {mark}, modules: {inputs: {input}}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === input ? "input" : "mark", resolve: id => id === "input" ? input : mark},
    ...(mode === "extension" ? {extensions: []} : {}), ...(mode === "module" ? {sourceType: "module" as const} : {})};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  const first = realm === undefined ? run(source, options) : realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot;
  try {snapshot = JSON.parse(await dump(realm ?? first, {onFailure: "checkpoint"}));}
  finally {await realm?.close();}
  expect(calls).toBe(1);
  input.before = 99;
  input.large = "changed";
  const restoredOptions = {...options, snapshot, budget: new Budget()};
  const resumed = mode === "realm" ? createRealm(restoredOptions) : undefined;
  try {
    const result = await (resumed === undefined ? run(source, restoredOptions) : resumed.evaluate("return input.before;"));
    expect(result).toMatchObject({ok: true, returnValue: mode === "module" ? {value: 7} : 7});
  } finally {await resumed?.close();}
  expect(calls).toBe(1);
});

it("does not reread normalized module getters during execution recovery", async () => {
  const input = {before: 7, large: "x".repeat(256)};
  const reads: string[] = [];
  const modules = {get inputs() {reads.push("module"); return {get input() {reads.push("export"); return input;}};}};
  const hostInputIdentity = {id: () => "input", resolve: () => input};
  const source = 'const {input}=await import("inputs");return input.before';
  const first = run(source, {modules, hostInputIdentity, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  expect(reads).toEqual(["module", "export"]);
  expect(await run(source, {modules, snapshot, hostInputIdentity})).toMatchObject({ok: true, returnValue: 7});
  expect(reads).toEqual(["module", "export"]);
});

it.each(["run", "realm"])("reconnects completed module functions without rereading metadata in %s", async mode => {
  const fn = (_a: unknown, _b: unknown) => 7;
  const blocker = {large: "x".repeat(256)};
  const source = 'const a=await import("one");const b=await import("two");return [a.fn(),a.fn.length,b.blocker.large.length,a===await import("one")]';
  const options = {modules: {one: {fn}, two: {blocker}}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === blocker ? "blocker" : "fn", resolve: id => id === "blocker" ? blocker : fn}};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  const first = realm === undefined ? run(source, options) : realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot;
  try {snapshot = JSON.parse(await dump(realm ?? first, {onFailure: "checkpoint"}));}
  finally {await realm?.close();}
  const replacement = () => 9;
  Object.defineProperty(replacement, "length", {get() {throw new Error("Repeated function metadata");}});
  const restoredOptions = {snapshot, hostInputIdentity: {
    id: value => value === blocker ? "blocker" : "fn", resolve: id => id === "blocker" ? blocker : replacement}};
  const resumed = mode === "realm" ? createRealm(restoredOptions) : undefined;
  try {
    expect(await (resumed === undefined ? run(source, restoredOptions) : resumed.evaluate('return [a.fn(),a.fn.length,b.blocker.large.length,a===await import("one")]')))
      .toMatchObject({ok: true, returnValue: [9, 2, 256, true]});
  } finally {await resumed?.close();}
});

it.each(["run", "realm"])("preserves native Promise aliases across pending module copies in %s", async mode => {
  const promise = new Promise<number>(() => {});
  const data = {large: "x".repeat(256), promise};
  const source = 'const a=await import("one");const b=await import("two");return [a.promise===b.data.promise,await a.promise,await b.data.promise]';
  const options = {modules: {one: {promise}, two: {data}}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: value => value === data ? "data" : "promise", resolve: id => id === "data" ? data : promise}};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  const first = realm === undefined ? run(source, options) : realm.evaluate(source);
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot;
  try {snapshot = JSON.parse(await dump(realm ?? first, {onFailure: "checkpoint"}));}
  finally {await realm?.close();}
  const replacement = new Promise<number>(() => {});
  const newData = {large: "changed", promise: replacement};
  const restoredOptions = {snapshot,
    hostInputIdentity: {id: value => value === newData ? "data" : "promise", resolve: id => id === "data" ? newData : replacement},
    hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled" as const, value: 7}})};
  const resumed = mode === "realm" ? createRealm(restoredOptions) : undefined;
  try {
    expect(await (resumed === undefined ? run(source, restoredOptions) : resumed.evaluate('return [a.promise===b.data.promise,await a.promise,await b.data.promise]')))
      .toMatchObject({ok: true, returnValue: [true, 7, 7]});
  } finally {await resumed?.close();}
});

it("does not reevaluate import options before retrying the saved namespace copy", async () => {
  const source = 'let reads=0;const result=await import("input", {get with(){reads++;return new Proxy({}, {ownKeys(){reads++;return []}})}});return [reads,result.value.length]';
  const first = run(source, {modules: {input: {value: "x".repeat(256)}}, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const second = run(source, {snapshot, budget: new Budget({stringLength: 128})});
  await expect(second).rejects.toMatchObject({budget: "stringLength"});
  snapshot = JSON.parse(await dump(second, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: [2, 256]});
});

it.each(["module", "realm"])("retains a static host import during %s linking", async mode => {
  const input = {before: 7, large: "x".repeat(256)};
  const source = 'import {input} from "inputs";export const value=input.before';
  const options = {modules: {inputs: {input}}, budget: new Budget({stringLength: 128}),
    hostInputIdentity: {id: () => "input", resolve: () => input}};
  const realm = mode === "realm" ? createRealm(options) : undefined;
  const first = realm === undefined ? run(source, {...options, sourceType: "module"}) : realm.evaluate(source, {sourceType: "module"});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot;
  try {snapshot = JSON.parse(await dump(realm ?? first, {onFailure: "checkpoint"}));}
  finally {await realm?.close();}
  input.before = 99;
  const restoredOptions = {...options, snapshot, budget: new Budget()};
  const resumed = mode === "realm" ? createRealm(restoredOptions) : undefined;
  try {
    expect(await (resumed === undefined ? run(source, {...restoredOptions, sourceType: "module"}) : resumed.evaluate(source, {sourceType: "module"})))
      .toMatchObject({ok: true, returnValue: {value: 7}});
  } finally {await resumed?.close();}
});
