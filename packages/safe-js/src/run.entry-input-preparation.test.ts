import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

it.each([false, true])("retains partial entry arguments before a budget failure (extensions=%s)", async extensions => {
  const input = {before: 7, large: "x".repeat(256)};
  const args = [input];
  const source = 'export default input=>[input.before,input.large.length]';
  const options = {...(extensions ? {extensions: []} : {}), entryPointArgs: args,
    hostInputIdentity: {id: value => value === input ? "input" : "args", resolve: id => id === "input" ? input : args}};
  const first = run(source, {...options, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  input.before = 99;
  input.large = "changed";
  expect(await run(source, {...options, snapshot})).toMatchObject({ok: true, returnValue: [7, 256]});
});

it.each([false, true])("checks entry array capacity before copying its elements (extensions=%s)", async extensions => {
  await expect(run('export default (...args)=>args.length', {
    ...(extensions ? {extensions: []} : {}), entryPointArgs: [() => 1, 2], budget: new Budget({arrayLength: 1})
  })).rejects.toMatchObject({budget: "arrayLength"});
});

it.each([false, true])("keeps entry iteration and aliases through repeated restore (extensions=%s)", async extensions => {
  let reads = 0;
  const input = {before: 7, large: "x".repeat(256)};
  const args = [input, input];
  args[Symbol.iterator] = function* () {reads++; yield input; yield input;};
  const hostInputIdentity = {id: () => "input", resolve: () => input};
  const source = 'export default (a,b)=>[a===b,a.before,a.large.length]';
  const first = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: args, hostInputIdentity,
    budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  let snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  input.before = 99;
  for (let cycle = 0; cycle < 2; cycle++) {
    const resumed = run(source, {...(extensions ? {extensions: []} : {}), snapshot, hostInputIdentity,
      budget: new Budget({stringLength: cycle === 0 ? 128 : 1024})});
    if (cycle === 0) {
      await expect(resumed).rejects.toMatchObject({budget: "stringLength"});
      snapshot = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
    } else expect(await resumed).toMatchObject({ok: true, returnValue: [true, 7, 256]});
  }
  expect(reads).toBe(1);
});

it("preserves earlier bindings, metadata, and modules across entry preparation", async () => {
  const fn = () => 13;
  const input = {before: 7, large: "x".repeat(256)};
  const source = 'import {value} from "module";export default arg=>[fn(),import.meta.tag,value,arg.before]';
  const options = {bindings: {fn}, modules: {module: {value: 17}}, importMeta: {tag: 19}, entryPointArgs: [input],
    hostInputIdentity: {id: value => value === input ? "input" : "fn", resolve: id => id === "input" ? input : fn}};
  const first = run(source, {...options, budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot, hostInputIdentity: options.hostInputIdentity})).toMatchObject({ok: true, returnValue: [13, 19, 17, 7]});
});

it.each([false, true])("reconnects native Promises across completed and unfinished entry arguments (extensions=%s)", async extensions => {
  const promise = new Promise<number>(() => {});
  const input = {large: "x".repeat(256), promise};
  const source = 'export default async (a,b)=>[a===b.promise,await a,await b.promise]';
  const first = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [promise, input],
    hostInputIdentity: {id: value => value === input ? "input" : "promise", resolve: id => id === "input" ? input : promise},
    budget: new Budget({stringLength: 128})});
  await expect(first).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(first, {onFailure: "checkpoint"}));
  const replacement = new Promise<number>(() => {});
  const newInput = {large: "changed", promise: replacement};
  expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot,
    hostInputIdentity: {id: value => value === newInput ? "input" : "promise", resolve: id => id === "input" ? newInput : replacement},
    hostCallResumeProvider: request => ({...request, outcome: {status: "fulfilled", value: 11}})}))
    .toMatchObject({ok: true, returnValue: [true, 11, 11]});
});
