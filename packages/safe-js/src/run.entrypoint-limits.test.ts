import {expect, it} from "vitest";
import {run, Budget, declareHostOperation, admitNativePromiseProperties} from "./core.js";
import {dump} from "./dump.js";

it.each([false, true])("checks imported entry argument limits (extensions=%s)", async extensions => {
  for (const [budget, value] of [
    ["stringLength", "x".repeat(100)],
    ["arrayLength", Array(100).fill(0)],
    ["stringLength", {nested: new Map([["value", "x".repeat(100)]])}],
    ["arrayLength", {nested: new Set(Array.from({length: 100}, (_, i) => i))}],
    ["arrayLength", new Uint8Array(100)]
  ] as const) {
    await expect(run("export default () => 1;", {
      ...(extensions ? {extensions: []} : {}), entryPointArgs: [value], budget: new Budget({[budget]: 16})
    }).then(result => result.ok ? result.returnValue : result.error)).rejects.toMatchObject({budget, current: 100, limit: 16});
  }
});

it.each([false, true])("accepts cyclic aliased entry arguments at the limit (extensions=%s)", async extensions => {
  const input: {text: string; values: number[]; self?: unknown} = {text: "x".repeat(16), values: Array(16).fill(0)};
  input.self = input;
  expect(await run("export default (a,b) => a===b && a.self===a && a.text.length===16 && a.values.length===16;", {
    ...(extensions ? {extensions: []} : {}), entryPointArgs: [input, input],
    budget: new Budget({stringLength: 16, arrayLength: 16})
  })).toMatchObject({ok: true, returnValue: true});
});

it.each([false, true])("checks symbol-keyed argument data (extensions=%s)", async extensions => {
  for (const input of [{}, []]) {
    Object.defineProperty(input, Symbol.for("payload"), {value: "x".repeat(100), enumerable: true});
    await expect(run("export default () => 1;", {
      ...(extensions ? {extensions: []} : {}), entryPointArgs: [input], budget: new Budget({stringLength: 16})
    }).then(result => result.ok ? result.returnValue : result.error)).rejects.toMatchObject({budget: "stringLength", current: 100, limit: 16});
  }
});

it.each([false, true])("does not count built-in RegExp storage as imported data keys (extensions=%s)", async extensions => {
  expect(await run("export default r => r.test('x');", {
    ...(extensions ? {extensions: []} : {}), entryPointArgs: [/x/], budget: new Budget({stringLength: 1})
  })).toMatchObject({ok: true, returnValue: true});
});

it.each([false, true])("still checks RegExp cursor values and user metadata (extensions=%s)", async extensions => {
  for (const [key, value] of [["lastIndex", "xx"], ["xx", 0], ["x", "xx"], [Symbol("xx"), 0]] as const) {
    const input = /x/;
    Object.defineProperty(input, key, {value});
    await expect(run("export default () => 1;", {
      ...(extensions ? {extensions: []} : {}), entryPointArgs: [input], budget: new Budget({stringLength: 1})
    })).rejects.toMatchObject({budget: "stringLength", current: 2, limit: 1});
  }
});

it.each([false, true])("preserves small string budgets for generated iterator results (extensions=%s)", async extensions => {
  expect(await run("async function* f(){yield 1} return (await f().next()).value;", {
    ...(extensions ? {extensions: []} : {}), budget: new Budget({stringLength: 1})
  })).toMatchObject({ok: true, returnValue: 1});
});

it.each([false, true].flatMap(extensions => ["Map", "Set", "boxed", "Promise"].map(kind => ({extensions, kind}))))(
  "checks symbol-keyed metadata on $kind arguments (extensions=$extensions)", async ({extensions, kind}) => {
    const input = kind === "Map" ? new Map() : kind === "Set" ? new Set()
      : kind === "boxed" ? Object("x") : Promise.resolve(1);
    Object.defineProperty(input, Symbol.for("payload"), {value: "x".repeat(100), enumerable: true});
    if (kind === "Promise") admitNativePromiseProperties(input as Promise<unknown>, [Symbol.for("payload")]);
    await expect(run("export default () => 1;", {
      ...(extensions ? {extensions: []} : {}), entryPointArgs: [input], budget: new Budget({stringLength: 16})
    }).then(result => result.ok ? result.returnValue : result.error)).rejects.toMatchObject({budget: "stringLength", current: 100, limit: 16});
  }
);

it.each([false, true])("checks imported property key lengths (extensions=%s)", async extensions => {
  for (const input of [{}, []]) {
    for (const key of ["x".repeat(100), Symbol("x".repeat(100))]) {
      Object.defineProperty(input, key, {value: 1, enumerable: true, configurable: true});
      await expect(run("export default () => 1;", {
        ...(extensions ? {extensions: []} : {}), entryPointArgs: [input], budget: new Budget({stringLength: 16})
      }).then(result => result.ok ? result.returnValue : result.error)).rejects.toMatchObject({budget: "stringLength", current: 100, limit: 16});
      Reflect.deleteProperty(input, key);
    }
  }
});

it.each([false, true])("preserves admitted entry strings under a lower restored limit (extensions=%s)", async extensions => {
  const source = "export default value => value;";
  const input = "x".repeat(100);
  const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [input]});
  expect(await original).toMatchObject({ok: true, returnValue: input});
  const snapshot = JSON.parse(await dump(original));
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot, budget: new Budget({stringLength: 16})}))
      .toMatchObject({ok: true, returnValue: input});
  }
});

it.each([false, true])("requires capacity for retained entry arrays (extensions=%s)", async extensions => {
  const source = "export default () => 1;";
  const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [Array(100).fill(0)]});
  expect(await original).toMatchObject({ok: true, returnValue: 1});
  const snapshot = JSON.parse(await dump(original));
  await expect(run(source, {...(extensions ? {extensions: []} : {}), snapshot, budget: new Budget({arrayLength: 16})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength"});
});

it.each([false, true])("retains admitted strings in suspended entry arguments (extensions=%s)", async extensions => {
  const source = "export default async (value, alias, key, symbol) => {prefix();await wait();return [value===alias,value.text,value[symbol],value[key]];};";
  const key = "key".repeat(30), text = "x".repeat(100);
  const symbol = Symbol("entry");
  const input = {[key]: 1, text, [symbol]: text};
  const expected = {ok: true, returnValue: [true, text, text, 1]};
  let effects = 0;
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const prefix = () => {effects++;};
  const original = run(source, {...(extensions ? {extensions: []} : {}), entryPointArgs: [input, input, key, symbol],
    bindings: {prefix, wait: declareHostOperation(() => {entered.resolve();return pending.promise;}, "re-issue")}});
  await entered.promise;
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));} finally {pending.resolve();}
  expect(await original).toMatchObject(expected);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {...(extensions ? {extensions: []} : {}), snapshot, budget: new Budget({stringLength: 16}),
      bindings: {prefix, wait: declareHostOperation(() => Promise.resolve(), "re-issue")}})).toMatchObject(expected);
  }
  expect(effects).toBe(1);
});
