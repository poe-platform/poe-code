import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./vector-math.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1, including IEEE overflow and NaN operands.
test.each(native)("evaluates $expression", async ({ expression, result }) => {
  const evaluated = await evaluateScad(`echo(${expression});`);
  expect(evaluated.echoes.map(echo => echo.text)).toEqual([`ECHO: ${result}`]);
});
