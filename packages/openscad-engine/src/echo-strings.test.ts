import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./echo-strings.native.json" with { type: "json" };

test.each(native.cases)("matches native string display: $name", async row => {
  const result = await evaluateScad(row.source);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text + "\n").join("")).toBe(row.output);
});

test("accounts for emitted UTF-8 bytes in unescaped echo strings", async () => {
  const source = String.raw`echo("é\n\"\\");`, expected = 'ECHO: "é\n"\\"';
  const bytes = new TextEncoder().encode(expected).length;
  const result = await evaluateScad(source, { maxOutputBytes: bytes });
  expect(result.echoes[0]?.text).toBe(expected);
  await expect(evaluateScad(source, { maxOutputBytes: bytes - 1 })).rejects.toThrow("output byte limit exceeded");
});
