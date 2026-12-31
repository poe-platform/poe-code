import { expect, it, vi } from "vitest";
import { Budget } from "./budget.js";
import { allocateProducedSandboxValue, createSandboxMap, createSandboxSet, type SandboxValue } from "./values.js";
import {run} from "../run.js";
import {getCollectionProperties} from "./collection-properties.js";

it.each([false, true])("checks non-enumerable produced data on arrays=%s", array => {
  const value = Object.defineProperty(array ? [] : {}, "hidden", { value: "x".repeat(17) });
  expect(() => allocateProducedSandboxValue(value, new Budget({ stringLength: 16 })))
    .toThrow(expect.objectContaining({ code: "budgetExceeded", budget: "stringLength" }));
});

it.each([false, true])("does not invoke produced accessors on arrays=%s", array => {
  const getter = vi.fn(() => "value");
  const value = Object.defineProperty(array ? [1] : {}, array ? "0" : "value", { get: getter, enumerable: true });
  allocateProducedSandboxValue(value, new Budget());
  allocateProducedSandboxValue(value, new Budget({stringLength: 1, arrayLength: 1}));
  expect(getter).not.toHaveBeenCalled();
});

it("handles sparse arrays and cyclic non-enumerable produced data", () => {
  const value = new Array(4);
  Object.defineProperty(value, "self", { value });
  Object.defineProperty(value, "last", { value: "four" });
  expect(allocateProducedSandboxValue(value, new Budget({ arrayLength: 4, stringLength: 4 }))).toBe(value);
});

it.each([{}, {arrayLength: 2}, {stringLength: 5}])("admits deep produced graphs with limits %j", limits => {
  let value: SandboxValue = "value";
  for (let depth = 0; depth < 12_000; depth++) value = [value];
  expect(allocateProducedSandboxValue(value, new Budget(limits))).toBe(value);
});

it("checks deep collection contents without overflowing the native stack", () => {
  let value: SandboxValue = "too long";
  for (let depth = 0; depth < 4_000; depth++) value = {child: createSandboxMap([[0, createSandboxSet([value])]])};
  expect(() => allocateProducedSandboxValue(value, new Budget({stringLength: 5})))
    .toThrow(expect.objectContaining({budget: "stringLength", current: 8, limit: 5}));
});

it.each([{}, {arrayLength: 2, stringLength: 30_000}])("parses deeply nested JSON with limits %j", async limits => {
  expect(await run(`return JSON.parse('['.repeat(12000)+'0'+']'.repeat(12000)).length`, {budget: new Budget(limits)}))
    .toMatchObject({ok: true, returnValue: 1});
});

it("preserves collection-property admission before entry keys and values", () => {
  const value = createSandboxMap([["second", "third"]]);
  getCollectionProperties(value).hidden = {first: "first"};
  expect(() => allocateProducedSandboxValue(value, new Budget({stringLength: 4})))
    .toThrow(expect.objectContaining({budget: "stringLength", current: 5, limit: 4}));
});
