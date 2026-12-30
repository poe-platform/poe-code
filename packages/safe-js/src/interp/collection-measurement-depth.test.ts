import {expect, it} from "vitest";
import {createSandboxClosure, createSandboxMap, createSandboxSet, getCollectionProperties, isSandboxMap, measureSandboxData, type SandboxValue} from "./values.js";

it.each(["Map", "Set"] as const)("measures deep %s entries without native recursion", kind => {
  let value: SandboxValue = "leaf";
  for (let depth = 0; depth < 2500; depth++) value = kind === "Map"
    ? createSandboxMap([[0, value]]) : createSandboxSet([value]);
  expect(measureSandboxData([value])).toBe(5004);
});

it.each(["Map", "Set"] as const)("preserves live %s iteration when a retained callback appends an entry", kind => {
  const collection = kind === "Map" ? createSandboxMap() : createSandboxSet();
  let mutate = true;
  const trigger = createSandboxClosure({call: () => undefined, retainedValues: () => {
    if (mutate) {
      mutate = false;
      if (isSandboxMap(collection)) collection.entries.set(1, "appended");
      else collection.values.add("appended");
    }
    return [];
  }});
  if (isSandboxMap(collection)) collection.entries.set(0, trigger);
  else collection.values.add(trigger);
  const measured = measureSandboxData([collection]);
  // Slot count is read before iteration; appended values are visited live.
  expect(measured).toBe(measureSandboxData([collection]) - 1);
});

it.each(["Map", "Set"] as const)("reads later %s property descriptors after earlier retained callbacks", kind => {
  const collection = kind === "Map" ? createSandboxMap() : createSandboxSet();
  const properties = getCollectionProperties(collection);
  properties.first = createSandboxClosure({call: () => undefined, retainedValues: () => {
    properties.later = "longer value";
    return [];
  }});
  properties.later = "old";
  const measured = measureSandboxData([collection]);
  expect(measured).toBe(measureSandboxData([collection]));
});

it.each([false, true])("closes nested collection iterators without replacing a descendant failure (cleanup throws=%s)", throws => {
  const failure = new Error("measurement failed");
  const closed: string[] = [];
  const trigger = createSandboxClosure({call: () => undefined, retainedValues: () => {throw failure;}});
  const inner = createSandboxMap(), outer = createSandboxMap();
  for (const [collection, name, child] of [[inner, "inner", trigger], [outer, "outer", inner]] as const) {
    Object.defineProperty(collection.entries, Symbol.iterator, {value: function* () {
      try {yield [0, child];}
      finally {closed.push(name); if (throws) throw new Error("cleanup failed");}
    }});
  }
  expect(() => measureSandboxData([outer])).toThrow(failure);
  expect(closed).toEqual(["inner", "outer"]);
});
