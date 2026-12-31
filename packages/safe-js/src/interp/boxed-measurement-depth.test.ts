import {expect, it} from "vitest";
import {createSandboxBox} from "./boxed.js";
import {createSandboxClosure, measureSandboxData} from "./values.js";
import {setSandboxPrototype} from "./object-model.js";

it.each([1, true, "x", 1n, Symbol("payload")])("measures deep boxed %s properties without native recursion", primitive => {
  let value: unknown = "leaf";
  for (let depth = 0; depth < 4096; depth++) value = Object.assign(createSandboxBox(primitive), {next: value});
  const payload = typeof primitive === "symbol" ? 0 : typeof primitive === "string" ? 1 : 8;
  expect(measureSandboxData([value])).toBe(4096 * (6 + payload) + 4 + (typeof primitive === "symbol" ? 8 : 0));
});

it("reads the boxed prototype after the payload callback and properties after the prototype callback", () => {
  const primitive = Symbol("payload");
  const box = createSandboxBox(primitive);
  const events: string[] = [];
  const property = createSandboxClosure({call: () => undefined, retainedValues: () => {events.push("property"); return [];}});
  const prototype = {callback: createSandboxClosure({call: () => undefined, retainedValues: () => {
    events.push("prototype");
    Object.defineProperty(box, "hidden", {value: property});
    return [];
  }})};
  measureSandboxData([box], {}, undefined, symbol => {
    expect(symbol).toBe(primitive);
    events.push("payload");
    setSandboxPrototype(box, prototype);
  });
  expect(events).toEqual(["payload", "prototype", "property"]);
});
