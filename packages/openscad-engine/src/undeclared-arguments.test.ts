import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./undeclared-arguments.native.json" with { type: "json" };

test.each(native)("retains undeclared named arguments: $source", async row => {
  const result = await evaluateScad(row.source);
  expect(result.echoes.map(echo => echo.text)).toEqual(row.echoes);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(row.warnings);
});
