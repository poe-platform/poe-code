import { expect, test } from "vitest";
import { evaluateScad, parseScad } from "./index.js";

// Echoes and warnings recorded with OpenSCAD 2026.11-RC1.
test.each([
  ['echo(let(a=2,[1,2],b=a+3)b);', ["5"], ["Assignment without variable name [1, 2]"]],
  ['echo(let(echo("unnamed"),a=2)a);', ['"unnamed"', "2"], ["Assignment without variable name undef"]],
  ['let(echo("unnamed"),a=2)echo(a);', ['"unnamed"', "2"], ["Assignment without variable name undef"]],
  ['echo(let(a=1,a=echo("duplicate")2)a);', ['"duplicate"', "1"], ['Ignoring duplicate variable assignment "a" = 2']],
  ['let(a=1,a=echo("duplicate")2)echo(a);', ['"duplicate"', "1"], ['Ignoring duplicate variable assignment "a" = 2']],
  ['echo([for(a=[1,2],[3,4]) a]);', ["[1, 1, 2, 2]"], []],
  ['echo([for([1,2]) 5]);', ["[5, 5]"], []],
  ['for([1,2])echo("body");', ['"body"', '"body"'], []],
  ['echo([for(a=0;a<2;a=a+1,echo("update"))a]);', ['"update"', '"update"', "[0, 1]"], ["Assignment without variable name undef", "Assignment without variable name undef"]],
  ['echo([for(echo("init"),a=0;a<2;a=a+1)a]);', ['"init"', "[0, 1]"], ["Assignment without variable name undef"]],
  ['echo([for(a=0,a=1;a<3;a=a+1)a]);', ["[0, 1, 2]"], ['Ignoring duplicate variable assignment "a" = 1']],
  ['echo([for(a=0;a<3;a=a+1,a=a+1)a]);', ["[0, 1, 2]"], [2, 3, 4].map(n => `Ignoring duplicate variable assignment "a" = ${n}`)]
] as const)("evaluates native bindings in %s", async (source, echoes, warnings) => {
  const result = await evaluateScad(source, { filename: "bindings.scad" });
  expect(result.echoes.map(e => e.text)).toEqual(echoes.map(text => "ECHO: " + text));
  expect(result.diagnostics.map(d => d.message)).toEqual(warnings);
  for (const diagnostic of result.diagnostics) expect(diagnostic.location).toMatchObject({ file: "bindings.scad", line: 1 });
});

test("retains unnamed expressions in the binding AST and printed function values", async () => {
  expect(parseScad("x=let(7,a=2)a;")[0]).toMatchObject({ value: { bindings: [{ value: { value: 7 } }, { name: "a", value: { value: 2 } }] } });
  const result = await evaluateScad("echo(function()let(7,a=2)a);");
  expect(result.echoes[0]?.text).toBe("ECHO: function() let(7, a = 2) a");
});

test("accounts for unnamed iteration work and diagnostic output", async () => {
  await expect(evaluateScad("echo([for([0:10000]) 1]);", { maxSteps: 100 })).rejects.toThrow("evaluation step limit");
  await expect(evaluateScad("echo([for(i=0;i<1000;i=i+1,1) i]);", { maxOutputBytes: 100 })).rejects.toThrow("output byte limit");
});
