import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {createBuiltinBindings} from "./globals.js";
import {Scope} from "./scope.js";

it.each(["declare", "assign", "conflict", "validate"])("handles %s through deep var environments", operation => {
  const root = new Scope();
  root.declare("target", "var", 0);
  let scope = root;
  for (let depth = 0; depth < 16384; depth++) scope = scope.child();
  switch (operation) {
    case "declare":
      scope.declareVar("fresh", {functionValue: 42});
      expect(root.lookup("fresh")).toEqual({found: true, kind: "var", value: 42});
      break;
    case "assign":
      scope.assignVar("target", 42, () => {throw new Error("Unexpected global setter");});
      expect(root.lookup("target")).toEqual({found: true, kind: "var", value: 42});
      break;
    case "conflict": expect(scope.findEvalVarConflict(new Set(["target"]))).toBeUndefined(); break;
    case "validate": expect(() => scope.validateEvalGlobalDeclarations(new Set(["target"]), new Set())).not.toThrow(); break;
  }
});

it("stops var writes and eval conflicts at the nearest function boundary", () => {
  const outer = new Scope({target: "outer"});
  const local = outer.child({}, {functionBoundary: true});
  const inner = local.child();
  inner.declareVar("target", {functionValue: "local"});
  inner.assignVar("target", "changed", () => {throw new Error("Unexpected global setter");});
  expect(local.lookup("target")).toMatchObject({kind: "var", value: "changed"});
  expect(outer.lookup("target")).toMatchObject({kind: "const", value: "outer"});
  expect(inner.findEvalVarConflict(new Set(["target"]))).toBeUndefined();
});

it("checks the nearest lexical conflict and preserves simple catch exceptions", () => {
  const root = new Scope({outer: 1});
  const caught = root.child({caught: 2}, {simpleCatchParameter: "caught"});
  const block = caught.child({inner: 3});
  expect(block.findEvalVarConflict(new Set(["outer", "caught", "inner"]))).toBe("inner");
  expect(caught.findEvalVarConflict(new Set(["outer", "caught"]))).toBe("outer");
  expect(caught.child({caught: 4}).findEvalVarConflict(new Set(["caught"]))).toBe("caught");
});

it("checks global declaration descriptors without reading their getters", () => {
  const builtins = new Scope(createBuiltinBindings({budget: new Budget()}));
  const global = builtins.child({}, {globalEnvironment: true}), object = builtins.captureFrame().objectEnvironment!;
  let reads = 0;
  Object.defineProperty(object, "locked", {get() {reads++; return 1;}, configurable: false});
  const block = global.child();
  expect(() => block.validateEvalGlobalDeclarations(new Set(["locked"]), new Set())).not.toThrow();
  expect(() => block.validateEvalGlobalDeclarations(new Set(["locked"]), new Set(["locked"])))
    .toThrow("Cannot declare global 'locked'.");
  expect(reads).toBe(0);
  Object.preventExtensions(object);
  expect(() => block.validateEvalGlobalDeclarations(new Set(["missing"]), new Set()))
    .toThrow("Cannot declare global 'missing'.");
  expect(() => block.child({}, {functionBoundary: true}).validateEvalGlobalDeclarations(new Set(["missing"]), new Set()))
    .not.toThrow();
});

it("forwards the exact global setter result once", async () => {
  const builtins = new Scope(createBuiltinBindings({budget: new Budget()}));
  const global = builtins.child({}, {globalEnvironment: true}), object = builtins.captureFrame().objectEnvironment!;
  const result = Promise.resolve();
  const calls: unknown[] = [];
  const returned = global.child().child().assignVar("target", 42, (receiver, key, value) => {
    calls.push([receiver, key, value]);
    return result;
  });
  expect(returned).toBe(result);
  expect(calls).toEqual([[object, "target", 42]]);
  await returned;
});
