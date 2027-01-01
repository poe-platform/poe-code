import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./duplicate-parameters.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1. Duplicate parameter declarations still
// occupy positional slots; an explicit named argument skips every such slot.
test.each(native)("binds repeated parameter names: $source", async row => {
  const result = await evaluateScad(row.source);
  expect(result.echoes.map(echo => echo.text)).toEqual(row.echoes);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(row.warnings);
});
