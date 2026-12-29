import { describe, expect, it } from "vitest";

import { parseEvalScript, parseModule, parseSourceModule } from "./parser.js";
import { run } from "../run.js";
import { boundIdentifiers, hoistedVarDeclarations } from "./bindings.js";

const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;

it("finds var declarations through deeply nested statements", () => {
  const module = parseModule("if(true){while(false)".repeat(2048) + "var value;" + "}".repeat(2048));
  const declarations = [...hoistedVarDeclarations(module.body)];
  expect(declarations).toHaveLength(1);
  expect([...boundIdentifiers(declarations[0].declarations[0].id)].map(node => node.name)).toEqual(["value"]);
});

it("visits hoisted declarations in source order without entering functions or classes", () => {
  const {node: module} = parseEvalScript(`
    var a;
    { var b; let hidden; const alsoHidden = 0; }
    if (true) var c; else var d;
    for (var e;;) { var f; break; }
    for (var g in {}) var h;
    for (var i of []) var j;
    while (false) var k;
    do { var l; } while (false);
    with ({}) var m;
    try { var n; } catch (error) { var o; } finally { var p; }
    switch (0) { case 0: var q; var r; break; default: var s; }
    function hiddenFunction() { var hidden; }
    class HiddenClass { method() { var hidden; } static { var hidden; } }
    var t;
  `);
  expect([...hoistedVarDeclarations(module.body)].flatMap(declaration =>
    declaration.declarations.flatMap(binding => [...boundIdentifiers(binding.id)].map(node => node.name))
  )).toEqual(Array.from("abcdefghijklmnopqrst"));
});

it("includes exported var declarations in source order", () => {
  const {module} = parseSourceModule("export var a; export const hidden = 0; export var b;");
  expect([...hoistedVarDeclarations(module.body)].flatMap(declaration =>
    declaration.declarations.flatMap(binding => [...boundIdentifiers(binding.id)].map(node => node.name))
  )).toEqual(["a", "b"]);
});

describe("declaration scope validation", () => {
  it.each([
    "const read = (value, value) => value;",
    "const read = (value, value) => { return value; };",
    "function read(value) { let value; }",
    "function read(value = 1) { const value = 2; }",
    "let value; { var value; }",
    "{ var value; let value; }",
    "{ let value; if (false) { var value; } }",
    "for (let value of [1]) { var value; }",
    "try { throw {}; } catch ({ value }) { var value; }",
    "try { throw 1; } catch (value) { let value; }",
    "{ function value() {} var value; }",
    "{ var value; function value() {} }"
  ])("rejects invalid lexical/var collisions before effects: %s", async (source) => {
      expect(() => new AsyncFunction(`"use strict"; ${source}`)).toThrow(SyntaxError);
    expect(() => parseModule(source)).toThrow();
    let effects = 0;
    await expect(
      run(`effect(); ${source}`, {
        bindings: {
          effect: () => {
            effects++;
          }
        }
      })
    ).rejects.toThrow();
    expect(effects).toBe(0);
  });

  it.each([
    "function read() { return 42; } var read; return read();",
    "function read() { return 1; } function read() { return 2; } return read();",
    "function read(value) { var value; return value; } return read(42);",
    "var value = 1; { let value = 2; value++; } return value;",
    "let value = 1; function read() { var value = 2; return value; } return [value, read()];",
    "var value = 1; try { throw 2; } catch (value) { var value = 3; } return value;",
    "for (var value of [1]) { let value = 2; value++; } return value;",
    "function read() { function value() { return 1; } function value() { return 2; } return value(); } return read();"
  ])("preserves valid shadowing and redeclarations: %s", async (source) => {
    const expected = await new AsyncFunction(`"use strict"; ${source}`)();
    expect(() => parseModule(source)).not.toThrow();
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});
