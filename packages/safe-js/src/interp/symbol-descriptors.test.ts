import { describe, expect, it } from "vitest";
import { run } from "../core.js";
import { Budget } from "./budget.js";
import { createSymbolGlobal } from "./globals/symbol.js";
import {
  hasGuestObjectState,
  materializeFunctionProperties,
  releaseObjectPrototype
} from "./object-model.js";
import { createSandboxClosure, measureSandboxData } from "./values.js";

describe("Symbol intrinsic descriptors", () => {
  it("tracks changed intrinsic properties and releases their retained data", () => {
    const budget = new Budget();
    const constructor = createSymbolGlobal(budget);
    try {
      expect(hasGuestObjectState(constructor)).toBe(false);
      Object.defineProperty(materializeFunctionProperties(constructor), "for", {
        value: "x".repeat(700)
      });
      expect(hasGuestObjectState(constructor)).toBe(true);
      expect(measureSandboxData([...budget.retainedValues()])).toBeGreaterThanOrEqual(700);
    } finally {
      releaseObjectPrototype(budget);
    }
    expect([...budget.retainedValues()]).toEqual([]);
  });

  it("allows guest capability properties without replacing the implementation", async () => {
    const capability = createSandboxClosure({ call: () => undefined, properties: { safe: 7 } });
    expect(
      await run("capability.safe=9;capability.call=7;return [capability.safe,capability.call,capability()]", {
        bindings: { capability }
      })
    ).toMatchObject({ ok: true, returnValue: [9, 7, undefined] });
    expect(Object.isFrozen(capability)).toBe(true);
  });
  it.each([
    ["length", false, false, true, "number"],
    ["name", false, false, true, "string"],
    ["prototype", false, false, false, "object"],
    ["for", true, false, true, "function"],
    ["keyFor", true, false, true, "function"],
    ...[
      "iterator", "asyncIterator", "hasInstance", "isConcatSpreadable", "match",
      "matchAll", "replace", "search", "species", "split", "toPrimitive",
      "toStringTag", "unscopables"
    ].map(key => [key, false, false, false, "symbol"])
  ])("matches native descriptor for %s", async (key, ...expected) => {
    const source = `const d=Object.getOwnPropertyDescriptor(Symbol,${JSON.stringify(key)});return [d.writable,d.enumerable,d.configurable,typeof d.value];`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([
    ["enumeration", "return Object.keys(Symbol);", []],
    [
      "registry method replacement",
      "const original=Symbol.for;Symbol.for=()=>7;const first=Symbol.for('key');Symbol.for=original;return [first,typeof Symbol.for('key')];",
      [7, "symbol"]
    ],
    ["registry method deletion", "return [delete Symbol.keyFor,Object.hasOwn(Symbol,'keyFor')];", [true, false]],
    [
      "name redefinition",
      "Object.defineProperty(Symbol,'name',{value:'Renamed'});return Symbol.name;",
      "Renamed"
    ],
    ["immutable well-known value", "try{Symbol.iterator=7}catch(error){return error.name}", "TypeError"],
    ["immutable prototype", "try{Symbol.prototype={}}catch(error){return error.name}", "TypeError"]
  ] as const)("matches native %s", async (_name, source, expected) => {
    expect(await run(source)).toMatchObject({
      ok: true,
      returnValue: expected
    });
  });
});
