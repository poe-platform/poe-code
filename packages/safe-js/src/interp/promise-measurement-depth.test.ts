import {expect, it} from "vitest";
import {createSandboxClosure, createSandboxPromise, getPromiseProperties, measureSandboxData, type SandboxValue} from "./values.js";

it.each(["fulfilled", "rejected", "property", "symbol"])("measures deep Promise %s graphs without native recursion", async kind => {
  const key = kind === "symbol" ? Symbol("next") : "next";
  let value: SandboxValue = "leaf", first = 0, units = 0;
  for (let depth = 0; depth < 4096; depth++) {
    const promise = createSandboxPromise(kind === "rejected" ? Promise.reject(value)
      : Promise.resolve(kind === "fulfilled" ? {next: value} : undefined), {trackReplay: false});
    if (kind === "property" || kind === "symbol") getPromiseProperties(promise)[key] = value;
    value = promise;
    if (depth < 2) {
      await Promise.resolve();
      const measured = measureSandboxData([value]);
      if (depth === 0) first = measured;
      else units = measured - first;
    }
  }
  await Promise.resolve();
  expect(measureSandboxData([value, value])).toBe(first + 4095 * units);
});

it.each(["settlement", "property"])("reads later Promise properties after the %s retained callback", async kind => {
  const callback = createSandboxClosure({call: () => undefined, retainedValues: () => {
    properties.later = "longer value";
    return [];
  }});
  const promise = createSandboxPromise(Promise.resolve(kind === "settlement" ? callback : undefined), {trackReplay: false});
  const properties = getPromiseProperties(promise);
  if (kind === "property") properties.first = callback;
  properties.later = "old";
  await Promise.resolve();
  expect(measureSandboxData([promise])).toBe(measureSandboxData([promise]));
});
