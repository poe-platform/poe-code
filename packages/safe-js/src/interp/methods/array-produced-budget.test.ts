import {expect, it} from "vitest";
import {Budget} from "../budget.js";
import {callArrayMethod} from "./array.js";

it("does not read sparse holes while accounting a push result", async () => {
  const reads: PropertyKey[] = [];
  const value = new Proxy(new Array(2048), {get(target, key, receiver) {
    if (key !== "length") reads.push(key);
    return Reflect.get(target, key, receiver);
  }});
  expect(await callArrayMethod(value, "push", [], {budget: new Budget(), callClosure: async () => undefined})).toBe(2048);
  expect(reads).toEqual([]);
});

it("does not invoke index accessors during allocation accounting", async () => {
  const value: unknown[] = [];
  let reads = 0;
  Object.defineProperty(value, "0", {get() {reads++; return "value";}, configurable: true});
  expect(await callArrayMethod(value, "push", [], {budget: new Budget(), callClosure: async () => undefined})).toBe(1);
  expect(reads).toBe(0);
});

it("checks nested sparse data values and terminates cycles", async () => {
  const value = new Array(2048);
  Object.defineProperty(value, "2047", {value: [value, "abcd"]});
  await expect(callArrayMethod(value, "push", [], {budget: new Budget({stringLength: 3}), callClosure: async () => undefined}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "stringLength"});
});
