import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./inverse-trig.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1: tiny angles, exact identities and adjacent doubles.
test.each(native)("evaluates $expression", async ({ expression, result }) => {
  const evaluated = await evaluateScad(`echo(${expression});`);
  expect(evaluated.echoes.map(echo => echo.text)).toEqual([`ECHO: ${result}`]);
});
