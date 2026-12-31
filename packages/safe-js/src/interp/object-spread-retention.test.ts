import {expect, it} from "vitest";
import {parseModule} from "../parse/parser.js";
import {Budget} from "./budget.js";
import {getGeneratorOrigin} from "./closure-origin.js";
import {interpret} from "./interpreter.js";
import {createSandboxClosure, isSandboxGenerator, measureSandboxData, reconcileCompiledValues} from "./values.js";

it.each(["object-spread", "object-rest", "object-pattern", "object"] as const)("accounts for values retained only by a suspended %s call", async kind => {
  const source = "{const iterator=(function*(){yield 1;})();iterator.next();return iterator;}";
  const result = await interpret(parseModule(source).body[0]);
  if (!result.ok || !isSandboxGenerator(result.returnValue)) throw new Error("Missing suspended generator");
  const generator = result.returnValue;
  const payload = {text: "small"};
  getGeneratorOrigin(generator)!.expressionStates = new Map([[1, {
    ...(kind === "object" ? {kind, value: {}, key: {}, phase: "key-convert"} as const : kind === "object-pattern" ? {kind, phase: "value", excludedKeys: ["a"], key: "a", current: undefined} as const
      : {...(kind === "object-rest" ? {kind, target: {}} : {kind}), value: {}, keys: ["a"], phase: "get"} as const), index: 0, property: {},
    call: {callee: createSandboxClosure({call: () => undefined, retainedValues: () => [payload]}), thisValue: undefined, args: []}
  }]]);
  const before = measureSandboxData([generator]);
  payload.text = "x".repeat(10005);
  expect(measureSandboxData([generator])).toBe(before + 10000);
  expect(() => reconcileCompiledValues(new Budget({dataSize: before + 9999}), [generator])).toThrow();
});
