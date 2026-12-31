import {expect, it} from "vitest";
import {createSandboxClosure, measureSandboxData} from "./values.js";
import {setSandboxPrototype} from "./object-model.js";

it("measures deep DataView backing-buffer links without native recursion", () => {
  let value: unknown = "leaf";
  for (let depth = 0; depth < 4096; depth++) {
    const buffer = new ArrayBuffer(1);
    Object.defineProperty(buffer, "next", {value, enumerable: true});
    value = new DataView(buffer);
  }
  expect(measureSandboxData([value])).toBe(4096 * 8 + 4);
});

it("reads DataView properties after prototype and buffer descendants, then captures sibling values", () => {
  const buffer = new ArrayBuffer(0);
  const view = new DataView(buffer);
  const events: string[] = [];
  const trigger = (name: string, change: () => void) => createSandboxClosure({
    call: () => undefined, retainedValues: () => {events.push(name); change(); return [];}
  });
  Object.defineProperty(view, "later", {value: "old", configurable: true});
  const property = trigger("property", () => Object.defineProperty(view, "later", {value: "after"}));
  setSandboxPrototype(view, {callback: trigger("prototype", () => {
    Object.defineProperty(buffer, "callback", {value: trigger("buffer", () => {
      Object.defineProperty(view, "first", {value: property});
      Object.defineProperty(view, "later", {value: "captured"});
    }), configurable: true});
  })});
  const measured = measureSandboxData([view]);
  expect(events).toEqual(["prototype", "buffer", "property"]);
  events.length = 0;
  // The buffer callback restores the same input on each measurement.
  expect(measureSandboxData([view])).toBe(measured);
});
