import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import native from "./parameter-overwrite.native.json" with { type: "json" };

test.each(native.cases)("matches native module parameter overwrites: $source", async row => {
  const result = await evaluateScad(row.source);
  expect(result.echoes.map(echo => echo.text)).toEqual(row.echoes);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(row.warnings);
});

test.each([
  ["-2", true], ["!false", true], ["[-1,[2,3]]", true], ["[1:2:5]", true],
  ["[x,2]", false], ["[1+1]", false], ["[1:x]", false], ["-x", false]
] as const)("recognizes native literal expression %s", async (expression, warning) => {
  const result = await evaluateScad(`module f(x=3){x=${expression};echo(x);}f();`);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(warning ? ['Parameter "x" is overwritten with a literal'] : []);
});

test("only warns for assignments in the module body, on every invocation", async () => {
  const result = await evaluateScad(`module f(x=1) {
    x=2;
    if (true) { x=3; echo(x); }
    echo(x);
  }
  f(); f(4);`, { filename: "model.scad" });
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 3", "ECHO: 2", "ECHO: 3", "ECHO: 2"]);
  expect(result.diagnostics).toEqual(Array.from({ length: 2 }, () => ({
    severity: "warning", message: 'Parameter "x" is overwritten with a literal',
    location: { file: "model.scad", line: 2, column: 5, offset: 20 }
  })));
});
