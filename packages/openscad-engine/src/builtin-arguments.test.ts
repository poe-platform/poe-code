import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./builtin-arguments.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1. Tests do not run native programs.
test.each(native)("matches native builtin argument handling: $source", async row => {
  const result = await evaluateScad(row.source);
  expect(result.echoes.map(echo => echo.text)).toEqual(row.echoes);
});

test("does not evaluate an unknown identifier while testing whether it is defined", async () => {
  const result = await evaluateScad("echo(is_undef(unknown=missing));");
  expect(result.diagnostics).toEqual([]);
});

test("charges nested character expansion to the value budget", async () => {
  await expect(evaluateScad("a=[for(i=[0:99])65]; echo(chr(a,a,a,a));", { maxValues: 300 }))
    .rejects.toThrow("value limit exceeded");
});

test("expands nested character lists in order", async () => {
  const result = await evaluateScad("function nest(n)=n?[nest(n-1)]:65; echo(chr(nest(80),66));");
  expect(result.echoes.map(echo => echo.text)).toEqual(['ECHO: "AB"']);
});
