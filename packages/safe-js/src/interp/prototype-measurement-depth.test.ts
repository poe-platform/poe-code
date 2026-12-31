import {expect, it} from "vitest";
import {createSandboxClosure, createSandboxMap, createSandboxSet, measureSandboxData} from "./values.js";
import {markDescriptorObject, setSandboxPrototype} from "./object-model.js";
import {createSandboxDate} from "./date.js";

it.each([
  {kind: "object", create: () => ({}), units: 1},
  {kind: "array", create: () => [], units: 1},
  {kind: "Map", create: () => createSandboxMap(), units: 1},
  {kind: "Set", create: () => createSandboxSet(), units: 1},
  {kind: "DataView", create: () => new DataView(new ArrayBuffer(0)), units: 2},
  {kind: "Uint8Array", create: () => new Uint8Array(0), units: 2},
  {kind: "Date", create: () => createSandboxDate(0), units: 9}
])("measures deep $kind prototype chains without native recursion", ({create, units}) => {
  let root: object | null = null;
  for (let index = 0; index < 4096; index++) {
    const value = create();
    setSandboxPrototype(value, root);
    root = value;
  }
  expect(measureSandboxData([root])).toBe(4096 * units);
});

it("visits symbols before prototypes and captures string properties after prototype descendants", () => {
  const events: string[] = [];
  let root: object | null = null;
  for (let index = 0; index < 64; index++) {
    const value = {[Symbol(String(index))]: 0, property: createSandboxClosure({
      call: () => undefined, retainedValues: () => {events.push(`property:${index}`); return [];}
    })};
    setSandboxPrototype(value, root);
    root = value;
  }
  measureSandboxData([root], {}, undefined, symbol => events.push(`symbol:${symbol.description}`));
  expect(events).toEqual([
    ...Array.from({length: 64}, (_, index) => `symbol:${63 - index}`),
    ...Array.from({length: 64}, (_, index) => `property:${index}`)
  ]);
});

it.each(["object", "array", "managed array"])("preserves %s property capture timing across prototype callbacks", kind => {
  const events: string[] = [];
  const owners: Array<Record<string, unknown> | unknown[]> = [];
  const replacement = createSandboxClosure({call: () => undefined, retainedValues: () => {
    events.push("new"); return [];
  }});
  const mutation = createSandboxClosure({call: () => undefined, retainedValues: () => {
    for (const owner of owners) owner[0] = replacement;
    return [];
  }});
  let root: object = {mutation};
  for (let index = 0; index < 64; index++) {
    const original = createSandboxClosure({call: () => undefined, retainedValues: () => {
      events.push(`old:${index}`); return [];
    }});
    const owner = kind === "object" ? {0: original} : [original];
    if (kind === "managed array") markDescriptorObject(owner);
    setSandboxPrototype(owner, root);
    owners.push(owner);
    root = owner;
  }
  measureSandboxData([root]);
  expect(events).toEqual(kind === "object" ? ["new"] : Array.from({length: 64}, (_, index) => `old:${index}`));
});
