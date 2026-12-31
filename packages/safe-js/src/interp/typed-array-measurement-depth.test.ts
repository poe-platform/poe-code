import {expect, it} from "vitest";
import {createSandboxClosure, measureSandboxData} from "./values.js";
import {setSandboxPrototype} from "./object-model.js";

it.each([Uint8Array, Float32Array].flatMap(Type => ["buffer", "view"].map(link => ({Type, name: Type.name, link}))))(
  "measures deep $name $link links without native recursion", ({Type, link}) => {
    let value: unknown = "leaf";
    for (let depth = 0; depth < 4096; depth++) {
      const buffer = new ArrayBuffer(Type.BYTES_PER_ELEMENT);
      const view = new Type(buffer);
      Object.defineProperty(link === "buffer" ? buffer : view, "next", {value, enumerable: true});
      value = view;
    }
    expect(measureSandboxData([value])).toBe(4096 * (7 + Type.BYTES_PER_ELEMENT) + 4);
});

it("captures typed array descriptors after prototype and buffer descendants, before visiting their values", () => {
  const buffer = new ArrayBuffer(1);
  const view = new Uint8Array(buffer);
  const events: string[] = [];
  let mutate = true;
  const callback = (name: string, change: () => void) => createSandboxClosure({
    call: () => undefined, retainedValues: () => {events.push(name); if (mutate) change(); return [];}
  });
  const property = callback("property", () => Object.defineProperty(view, "later", {value: "after"}));
  const bufferCallback = callback("buffer", () => {
    Object.defineProperty(view, "first", {value: property, configurable: true});
    Object.defineProperty(view, "later", {value: "captured", configurable: true});
  });
  setSandboxPrototype(view, {callback: callback("prototype", () => {
    Object.defineProperty(buffer, "callback", {value: bufferCallback});
  })});
  const measured = measureSandboxData([view]);
  expect(events).toEqual(["prototype", "buffer", "property"]);
  mutate = false;
  expect(measured - measureSandboxData([view])).toBe("captured".length - "after".length);
});

it("preserves thrown identity from a typed array property collector", () => {
  const failure = new Error("measurement failed");
  const view = new Uint8Array(1);
  Object.defineProperty(view, "callback", {value: createSandboxClosure({
    call: () => undefined, retainedValues: () => {throw failure;}
  })});
  expect(() => measureSandboxData([view])).toThrow(failure);
  expect(measureSandboxData(["fresh"])).toBe(5);
});
