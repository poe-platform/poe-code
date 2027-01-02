import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./lookup.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1, including malformed rows and non-finite entries.
test.each(native)("evaluates $expression", async ({ expression, result, warnings }) => {
  const evaluated = await evaluateScad(`echo(${expression});`);
  expect(evaluated.diagnostics.map(d => d.message)).toEqual(warnings);
  expect(evaluated.echoes.map(echo => echo.text)).toEqual([`ECHO: ${result}`]);
});
