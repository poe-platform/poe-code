import {expect, it} from "vitest";
import {Scope} from "./scope.js";

it.each(["lookup", "resolve", "assign", "this", "importMeta", "moduleId", "moduleEnvironment"])(
  "traverses deep lexical parents for %s without native recursion", async operation => {
    const metadata = {url: "memory:root"}, receiver = {value: 42};
    const root = new Scope({this: receiver}, undefined, metadata);
    root.declare("target", "let", 42);
    root.predeclare("pending", "let");
    root.moduleId = "memory:root";
    root.moduleEnvironment = {available: [], namespaces: {}};
    let scope = root;
    for (let depth = 0; depth < 16384; depth++) scope = scope.child();
    switch (operation) {
      case "lookup":
        expect(scope.lookup("target")).toEqual({found: true, kind: "let", value: 42});
        expect(scope.lookup("missing")).toEqual({found: false});
        expect(scope.lookup("undefined")).toEqual({found: true, kind: "const", value: undefined});
        expect(() => scope.lookup("pending")).toThrow("Cannot access 'pending' before initialization.");
        break;
      case "resolve": {
        const operations = {has: () => {throw new Error("Unexpected object lookup");}, get: () => undefined};
        expect(await scope.resolveBinding("target", operations)).toEqual({kind: "binding", scope: root, name: "target"});
        expect(await scope.resolveBinding("missing", operations)).toEqual({kind: "unresolvable", name: "missing"});
        expect(await scope.resolveBinding("undefined", operations)).toEqual({kind: "binding", scope: root, name: "undefined"});
        break;
      }
      case "assign":
        scope.assign("target", 43);
        expect(root.lookup("target")).toMatchObject({value: 43});
        expect(() => scope.assign("missing", 0)).toThrow("Cannot assign to undeclared binding 'missing'.");
        break;
      case "this": expect(scope.lookupThis()).toBe(receiver); break;
      case "importMeta": expect(scope.lookupImportMeta()).toBe(metadata); break;
      case "moduleId": expect(scope.lookupModuleId()).toBe("memory:root"); break;
      case "moduleEnvironment": expect(scope.lookupModuleEnvironment()).toBe(root.moduleEnvironment); break;
    }
  }
);

it("reads live imported bindings through deep alias chains", () => {
  const root = new Scope();
  root.declare("target", "let", 42);
  let scope = root, name = "target";
  for (let depth = 0; depth < 16384; depth++) {
    const next = new Scope();
    next.declareImport("alias", scope, name);
    scope = next;
    name = "alias";
  }
  expect(scope.lookup(name)).toEqual({found: true, kind: "const", value: 42});
  root.assign("target", 43);
  expect(scope.lookup(name)).toEqual({found: true, kind: "const", value: 43});
});

it("preserves import errors and immutable alias metadata", () => {
  const target = new Scope(), inner = new Scope(), outer = new Scope();
  inner.declareImport("inner", target, "target");
  outer.declareImport("outer", inner, "inner");
  expect(() => outer.lookup("outer")).toThrow("Missing imported binding 'inner'.");
  target.predeclare("target", "let");
  expect(() => outer.lookup("outer")).toThrow("Cannot access 'target' before initialization.");
  target.declare("target", "let", 42);
  expect(outer.lookup("outer")).toEqual({found: true, kind: "const", value: 42});
  expect(() => outer.assign("outer", 0)).toThrow("Cannot assign to const binding 'outer'.");
});

it.each(["moduleId", "moduleEnvironment"])("reads inherited %s metadata once", field => {
  const parent = new Scope(), child = parent.child(), environment = {available: [], namespaces: {}};
  let reads = 0;
  Object.defineProperty(parent, field, {get() {reads++; return field === "moduleId" ? "memory:root" : environment;}});
  expect(field === "moduleId" ? child.lookupModuleId() : child.lookupModuleEnvironment())
    .toBe(field === "moduleId" ? "memory:root" : environment);
  expect(reads).toBe(1);
});
