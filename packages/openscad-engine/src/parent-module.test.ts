import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";

// Recorded OpenSCAD 2026.11-RC1 module-stack queries.
test("exposes active user modules through functions, transforms and forwarded children", async () => {
  const result = await evaluateScad(`
    function current()=parent_module(0);
    module a(){ translate([0,0,0])b(); }
    module b(){ echo($parent_modules,current(),parent_module()); }
    a();
    module wrapper(){children();}
    wrapper()echo($parent_modules,current());
    module input(x){echo(x,$parent_modules);}
    module origin(){input(parent_module(0));input($parent_modules);}
    origin();
    module defaults(x=parent_module(0)){echo(x);}
    defaults();
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual([
    'ECHO: 2, "b", "a"', 'ECHO: 1, "wrapper"',
    'ECHO: "input", 2', 'ECHO: 1, 2', 'ECHO: "defaults"'
  ]);
  expect(result.diagnostics).toEqual([]);
});

test("validates parent module indices and reports the native empty-stack warning", async () => {
  const result = await evaluateScad(`
    echo(parent_module(0));
    module example(){echo(parent_module(0.8),parent_module(-0.9),parent_module(-1),parent_module(1),parent_module(undef),parent_module(true),parent_module(0,1));}
    example();
  `);
  expect(result.echoes.map(echo => echo.text)).toEqual(['ECHO: undef', 'ECHO: "example", "example", undef, undef, undef, undef, undef']);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual([
    "Parent module index (0) greater than the number of modules on the stack",
    "Negative parent module index (-1) not allowed",
    "Parent module index (1) greater than the number of modules on the stack",
    "parent_module() parameter could not be converted: argument 0: expected number, found undefined (undef)",
    "parent_module() parameter could not be converted: argument 0: expected number, found bool (true)",
    "parent_module() number of parameters does not match: expected 1, found 2"
  ]);
});

test("keeps module stack queries within the existing evaluation budgets", async () => {
  const source = 'module recursive(){echo(parent_module(0));recursive();}recursive();';
  await expect(evaluateScad(source, { maxCallDepth: 4 })).rejects.toThrow("call depth limit exceeded");
  await expect(evaluateScad(source, { maxOutputBytes: 10 })).rejects.toThrow("output byte limit exceeded");
});
