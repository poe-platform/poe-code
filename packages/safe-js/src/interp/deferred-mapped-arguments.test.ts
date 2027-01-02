import {expect, it, vi} from "vitest";
import {createRealm} from "../realm.js";
import * as argumentsApi from "./arguments.js";
import {Scope} from "./scope.js";
import {Budget} from "./budget.js";
import {createSandboxClosure, measureSandboxData, reconcileCompiledValues} from "./values.js";
import {DeferredArguments} from "./deferred-arguments.js";
import {scopeDataRoots} from "./scope-data-roots.js";

vi.mock("./scope-data-roots.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./scope-data-roots.js")>();
  return {...actual, scopeDataRoots: {...actual.scopeDataRoots, set: vi.fn(actual.scopeDataRoots.set)}};
});

it("does not register accounting roots for unread arguments", () => {
  const register = vi.mocked(scopeDataRoots.set);
  register.mockClear();
  try {
    const deferred = new DeferredArguments(["abc"]);
    expect(deferred.eligible).toBe(true);
    expect(register).not.toHaveBeenCalled();
    const root = deferred.root;
    const before = measureSandboxData([root]);
    expect(register).toHaveBeenCalledTimes(1);
    expect(measureSandboxData([root, deferred.resolve()])).toBe(before);
  } finally {register.mockClear();}
});

it.each([false, true])("defers mapped arguments until needed (retained closure=%s)", async retained => {
  const realm = createRealm({classicScripts: true});
  const create = vi.spyOn(argumentsApi, "createMappedSandboxArguments");
  try {
    expect(await realm.evaluate(`function hold(value){return ${retained ? "()=>value" : "value"}}var keep=hold('mapped-cost-marker');`))
      .toMatchObject({ok: true});
    // The returned closure's captured scope is measured before publication.
    expect(create.mock.calls.filter(([values]) => values[0] === "mapped-cost-marker")).toHaveLength(retained ? 1 : 0);
  } finally {create.mockRestore(); await realm.close();}
});

it("materializes live mapped parameters for exact accounting", () => {
  const callee = createSandboxClosure({call: () => undefined});
  const original = {text: "old"}, replacement = {text: "new payload"};
  const lazy = new Scope(), eager = new Scope();
  for (const scope of [lazy, eager]) scope.declare("value", "var", original);
  lazy.declareDeferredArguments("arguments", "var", [original], undefined, undefined, undefined,
    {scope: lazy, names: ["value"], callee});
  eager.declare("arguments", "var", argumentsApi.createMappedSandboxArguments([original], ["value"], eager, callee));
  const roots = lazy.retainedDataRoots(), eagerRoots = eager.retainedDataRoots();
  for (const scope of [lazy, eager]) scope.assign("value", replacement);
  expect(measureSandboxData(roots)).toBe(measureSandboxData(eagerRoots));
  const read = lazy.lookup("arguments");
  if (!read.found || !argumentsApi.isSandboxArguments(read.value)) throw new Error("Missing arguments");
  expect(read.value[0]).toBe(replacement);
  expect(read.value.callee).toBe(callee);
  expect(measureSandboxData([...roots, ...lazy.retainedDataRoots(), read.value]))
    .toBe(measureSandboxData([...eagerRoots, ...eager.retainedDataRoots()]));
});

it("preserves duplicate parameter mapping and initial unmapped slots", () => {
  const scope = new Scope();
  scope.declare("value", "var", "second");
  const input = ["first", "second"];
  scope.declareDeferredArguments("arguments", "var", input, undefined, undefined, undefined,
    {scope, names: ["value", "value"], callee: undefined});
  input[0] = "host changed input";
  scope.assign("value", "updated");
  const read = scope.lookup("arguments");
  if (!read.found || !argumentsApi.isSandboxArguments(read.value)) throw new Error("Missing arguments");
  expect([read.value[0], read.value[1]]).toEqual(["first", "updated"]);
  Object.defineProperty(read.value, "1", {writable: false});
  scope.assign("value", "later");
  expect(read.value[1]).toBe("updated");
});

it.each(["snapshot", "captureFrame", "retainedValues"] as const)("preserves mapped identity when %s materializes a binding", method => {
  const scope = new Scope();
  scope.declare("value", "var", 1);
  scope.declareDeferredArguments("arguments", "var", [1], undefined, undefined, undefined,
    {scope, names: ["value"], callee: undefined});
  scope.declareAlias("alias", "arguments");
  scope[method]();
  const first = scope.lookup("arguments"), second = scope.lookup("alias");
  expect(first).toEqual(second);
  if (!first.found || !argumentsApi.isSandboxArguments(first.value)) throw new Error("Missing arguments");
  scope.assign("value", 2);
  expect(first.value[0]).toBe(2);
});

it.each([false, true])("checks live mapped values against the data budget (held=%s)", held => {
  const scope = new Scope();
  scope.declare("value", "var", "small");
  scope.declareDeferredArguments("arguments", "var", ["small"], undefined, undefined, undefined,
    {scope, names: ["value"], callee: undefined});
  const roots = scope.retainedDataRoots();
  scope.assign("value", "x".repeat(1000));
  const budget = new Budget({dataSize: 500});
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    expect(() => reconcileCompiledValues(budget, roots)).toThrow(expect.objectContaining({budget: "dataSize"}));
  } finally {release?.();}
});

it("retries mapped initialization and preserves creation-hook assignments", () => {
  const scope = new Scope();
  scope.declare("value", "var", "original");
  scope.declareDeferredArguments("arguments", "var", ["original"], undefined, undefined, undefined,
    {scope, names: ["value"], callee: undefined});
  const roots = scope.retainedDataRoots();
  const original = argumentsApi.createMappedSandboxArguments;
  const create = vi.spyOn(argumentsApi, "createMappedSandboxArguments");
  create.mockImplementationOnce(() => {
    scope.lookup("arguments");
    throw Error("unreachable");
  }).mockImplementationOnce((...args) => {
    scope.assign("arguments", 7);
    scope.assign("value", "updated");
    return original(...args);
  });
  try {
    expect(() => measureSandboxData(roots)).toThrow("Cannot reenter deferred arguments initialization.");
    const value = scope.lookup("arguments");
    if (!value.found || !argumentsApi.isSandboxArguments(value.value)) throw Error("Missing arguments");
    expect(value.value[0]).toBe("updated");
    expect(scope.lookup("arguments")).toMatchObject({value: 7});
    // Older accounting roots retain the original parameter as well as arguments.
    expect(measureSandboxData(roots)).toBe(measureSandboxData([value.value, "original"]));
  } finally {create.mockRestore();}
});
