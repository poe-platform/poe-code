import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import native from "./chr.native.json" with { type: "json" };

test.each(native.cases)("matches native character conversion: $name", async row => {
  const result = await evaluateScad(row.source);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text + "\n").join("")).toBe(row.output);
});

test("bounds character range traversal even when no characters are emitted", async () => {
  await expect(evaluateScad("echo(chr([-1e10:1:-1]));", { maxValues: 100 })).rejects.toThrow("value limit");
});

test("cancels character range expansion before it completes", async () => {
  const controller = new AbortController(), reason = new Error("stop character range");
  const pending = evaluateScad("echo(chr([1:1e-20:2]));", { signal: controller.signal, maxValues: 1e12, maxSteps: 1e12 });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(pending).rejects.toBe(reason); }
  finally { clearTimeout(timer); }
});
