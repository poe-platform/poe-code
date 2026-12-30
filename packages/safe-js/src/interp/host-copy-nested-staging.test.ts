import {expect, it} from "vitest";
import {hostErrorData} from "../error/shape.js";
import {Budget} from "./budget.js";
import {createSubsetErrorValue} from "./exceptions.js";
import {copyHostValueToSandbox, wrapCallerInjectedBindings} from "./host-bridge.js";
import {HostCallJournal} from "./host-call.js";
import {createSandboxArguments, createSandboxClosure, measureSandboxData} from "./values.js";

const key = "k".repeat(100);

it.each([
  ["bigint", () => 10n ** 100n],
  ["arguments shell", () => createSandboxArguments([1])],
  ["arguments property", () => Object.assign(createSandboxArguments([1]), {[key]: 1})],
  ["arguments without iterator", () => { const args = createSandboxArguments([1]); Reflect.deleteProperty(args, Symbol.iterator); return args; }],
  ["shared arguments iterator", () => [Symbol.iterator, createSandboxArguments([1])]],
  ["object key", () => ({[key]: 1})],
  ["array property", () => Object.assign([], {[key]: 1})],
  ["indexed array property", () => Object.assign([7, 8], {[key]: 1})],
  ["symbol array property", () => Object.assign([], {[Symbol(key)]: 1})],
  ["symbol object property", () => ({[Symbol(key)]: 1})],
  ["buffer property", () => Object.assign(new ArrayBuffer(3), {[key]: 1})],
  ["DataView property", () => Object.assign(new DataView(new ArrayBuffer(3)), {[key]: 1})],
  ["typed array property", () => Object.assign(new Uint8Array(3), {[key]: 1})],
  ["boxed property", () => Object.assign(Object(7), {[key]: 1})],
  ["RegExp property", () => Object.assign(/abc/g, {[key]: 1})],
  ["Map property", () => Object.assign(new Map(), {[key]: 1})],
  ["Set property", () => Object.assign(new Set(), {[key]: 1})],
  ["Map entries", () => new Map([[1, 2], [3, 4]])],
  ["Set entries", () => new Set([1, 2])],
  ["function shell", () => function f() {}],
  ["function properties", () => { const f = function f() {}; return Object.assign(f, {self: f}); }],
  ["shared Error metadata", () => { const data = {code: "x".repeat(50)}; const a = new Error("a"), b = new Error("b"); hostErrorData.set(a, data); hostErrorData.set(b, data); return [a, b]; }],
  ["earlier Error metadata", () => { const data = {code: "x".repeat(50)}; const error = new Error("a"); hostErrorData.set(error, data); return [data, error]; }],
  ["cyclic Error metadata", () => { const error = new Error("x"); const data: Record<string, unknown> = {err: error}; data.self = data; hostErrorData.set(error, data); return [error, data]; }],
  ["Error metadata RegExp", () => { const error = new Error("x"); hostErrorData.set(error, {[key]: /abc/g}); return error; }],
  ["native AggregateError shell", () => new AggregateError([1, 2], "x")],
  ["replaced Error metadata", () => { const error = Object.assign(new Error("x"), {code: "A"}); hostErrorData.set(error, {code: "B"}); return error; }],
  ["native Error shell", () => new Error("x".repeat(100))],
  ["guest Error shell", () => createSubsetErrorValue("Error", "x".repeat(100), [], new Budget())],
  ["Promise shell", () => new Promise(() => {})],
  ["Promise shells", () => [new Promise(() => {}), new Promise(() => {})]],
  ["shared Promise tag", () => [Symbol.toStringTag, new Promise(() => {})]],
  ["Map symbol property", () => { const symbol = Symbol(key); return Object.assign(new Map([[symbol, 1]]), {[symbol]: 1}); }],
  ["Set symbol property", () => { const symbol = Symbol(key); return Object.assign(new Set([symbol]), {[symbol]: 1}); }]
] as const)("includes an earlier nested %s in later RegExp scratch checks", (_, create) => {
  const bindings = {values: [create(), /abc/g]};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  // /abc/g needs 12 more units while compiling than it retains afterwards.
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  const budget = new Budget({dataSize: size + 12});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
  expect(budget.currentDataSize).toBe(size);
});

it.each([
  ["Promise", () => new Promise(() => {})],
  ["arguments", () => createSandboxArguments([1])]
] as const)("does not apply input string limits to implicit %s symbols", (_, create) => {
  expect(() => wrapCallerInjectedBindings({value: create()}, {budget: new Budget({stringLength: 6})})).not.toThrow();
});

it("releases a string overwritten by aliased Map keys before later compilation", () => {
  const guest = createSandboxClosure({call: () => undefined});
  const native = () => undefined;
  const hostCalls = new HostCallJournal("source");
  hostCalls.nativeClosures.set(native, guest);
  const input = [new Map<unknown, unknown>([[native, "a".repeat(50)], [guest, "b".repeat(50)]]), /abc/g];
  const copied = copyHostValueToSandbox(input, [], {budget: new Budget(), hostCalls}, {seen: new WeakMap()}, "<root>");
  const budget = new Budget({dataSize: measureSandboxData([copied]) + 12});
  budget.chargeDataUsage(measureSandboxData([guest]));
  expect(() => copyHostValueToSandbox(input, [], {budget, hostCalls}, {seen: new WeakMap()}, "<root>")).not.toThrow();
});



it.each([
  ["object", () => ({[key]: /abc/g})],
  ["array", () => Object.assign([1], {[key]: /abc/g})],
  ["boxed", () => Object.assign(Object(7), {[key]: /abc/g})],
  ["RegExp", () => Object.assign(/abc/g, {[key]: /abc/g})],
  ["Map", () => Object.assign(new Map(), {[key]: /abc/g})],
  ["Set", () => Object.assign(new Set(), {[key]: /abc/g})],
  ["ArrayBuffer", () => Object.assign(new ArrayBuffer(3), {[key]: /abc/g})],
  ["DataView", () => Object.assign(new DataView(new ArrayBuffer(3)), {[key]: /abc/g})],
  ["typed array", () => Object.assign(new Uint8Array(3), {[key]: /abc/g})],
  ["Promise", () => Object.assign(new Promise(() => {}), {[key]: /abc/g})],
  ["arguments", () => Object.assign(createSandboxArguments([]), {[key]: /abc/g})],
  ["guest Error", () => Object.assign(createSubsetErrorValue("Error", "x", [], new Budget()), {[key]: /abc/g})]
] as const)("includes the current %s property key while copying its RegExp value", (_, create) => {
  const bindings = {value: create()};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it("preserves cycles and aliases in Error metadata", () => {
  const error = new Error("x");
  const data: Record<string, unknown> = {err: error};
  data.self = data;
  hostErrorData.set(error, data);
  const copied = wrapCallerInjectedBindings({error, data}, {budget: new Budget()}) as unknown as {error: {err: unknown; self: unknown}; data: {err: unknown; self: unknown}};
  expect(copied.error.err).toBe(copied.error);
  expect(copied.error.self).toBe(copied.data);
  expect(copied.data.err).toBe(copied.error);
  expect(copied.data.self).toBe(copied.data);
});

it("copies deeply nested Error metadata without recursive native calls", () => {
  let input = new Error("leaf");
  for (let depth = 0; depth < 2000; depth++) {
    const outer = new Error("outer");
    hostErrorData.set(outer, {inner: input});
    input = outer;
  }
  let copied = wrapCallerInjectedBindings({input}, {budget: new Budget()}).input as {message: string; inner?: unknown};
  for (let depth = 0; depth < 2000; depth++) copied = copied.inner as typeof copied;
  expect(copied.message).toBe("leaf");
});

it.each(["bigint", "object"] as const)("retains the correct peak after replacing a Map %s value", kind => {
  const guest = createSandboxClosure({call: () => undefined});
  const native = () => undefined;
  const hostCalls = new HostCallJournal("source");
  hostCalls.nativeClosures.set(native, guest);
  const previous = kind === "bigint" ? 10n ** 40n : {text: "x".repeat(50)};
  const replacement = kind === "bigint" ? 10n ** 40n + 1n : "b";
  const input = [new Map<unknown, unknown>([[native, previous], [guest, replacement]]), /abc/g];
  const copied = copyHostValueToSandbox(input, [], {budget: new Budget(), hostCalls}, {seen: new WeakMap()}, "<root>");
  const size = measureSandboxData([copied]);
  const retained = kind === "object" ? measureSandboxData([previous]) : 0;
  const copy = (extra: number) => {
    const budget = new Budget({dataSize: size + retained + extra});
    budget.chargeDataUsage(measureSandboxData([guest]));
    copyHostValueToSandbox(input, [], {budget, hostCalls}, {seen: new WeakMap()}, "<root>");
    return budget.currentDataSize;
  };
  expect(() => copy(11)).toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(copy(12)).toBe(size);
});
