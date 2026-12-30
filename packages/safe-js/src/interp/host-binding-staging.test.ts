import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";
import {createSandboxClosure, createSandboxPromise, getPromiseProperties, measureSandboxData} from "./values.js";

it("shares symbols measured in an earlier guest binding with later copied data", () => {
  const bindings = {first: createSandboxPromise(new Promise(() => {})), later: [Symbol.toStringTag, /abc/g]};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  const budget = new Budget({dataSize: size + 12});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
  expect(budget.currentDataSize).toBe(size);
});

it.each([false, true].flatMap(nested => [false, true].map(shrink => ({nested, shrink}))))(
  "refreshes captures changed by a binding getter before compilation (nested=$nested, shrink=$shrink)", ({nested, shrink}) => {
    const bindings = () => {
      const payload = {text: shrink ? "x".repeat(40) : ""};
      const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
      return {
        first: nested ? {closure} : closure,
        get later() {payload.text = shrink ? "" : "x".repeat(40); return /abc/g;}
      };
    };
    const copied = wrapCallerInjectedBindings(bindings(), {budget: new Budget()});
    const size = measureSandboxData(Object.values(copied));
    expect(() => wrapCallerInjectedBindings(bindings(), {budget: new Budget({dataSize: size + 11})}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    const budget = new Budget({dataSize: size + 12});
    expect(() => wrapCallerInjectedBindings(bindings(), {budget})).not.toThrow();
    expect(budget.currentDataSize).toBe(size);
  }
);

it("counts a symbol again after a mutable binding drops its last reference", () => {
  const bindings = () => {
    const symbol = Symbol("payload".repeat(5));
    const first = createSandboxPromise(new Promise(() => {}));
    getPromiseProperties(first).symbol = symbol;
    return {first, get drop() {delete getPromiseProperties(first).symbol; return 0;}, later: [symbol, /abc/g]};
  };
  const copied = wrapCallerInjectedBindings(bindings(), {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings(), {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings(), {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it("observes symbols without exempting them from later full measurements", () => {
  const symbol = Symbol("shared");
  const roots = [symbol, {symbol}];
  const baseline = measureSandboxData(roots);
  const observed = new Set<symbol>();
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(measureSandboxData(roots, undefined, undefined, value => observed.add(value))).toBe(baseline);
  }
  expect(observed).toEqual(new Set([symbol]));
});
