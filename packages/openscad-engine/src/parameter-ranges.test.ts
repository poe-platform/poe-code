import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import references from "./parameter-ranges.native.json" with { type: "json" };

// Additional warnings recorded with native 2026.11-RC1
// --check-parameter-ranges=true compared with its default false setting.
test.each(references)("checks builtin parameter ranges: $source", async ({ source, warnings }) => {
  const unchecked = await evaluateScad(source), checked = await evaluateScad(source, { checkParameterRanges: true });
  expect(checked.scene).toEqual(unchecked.scene);
  expect(checked.diagnostics.map(diagnostic => diagnostic.message)).toEqual([...unchecked.diagnostics.map(diagnostic => diagnostic.message), ...warnings]);
});

test("parameter range diagnostics preserve budgets, callbacks and source locations", async () => {
  const source = "\ncube(-1);";
  const result = await evaluateScad(source, { checkParameterRanges: true, filename: "/model.scad" });
  expect(result.diagnostics[0]?.location).toMatchObject({ file: "/model.scad", line: 2, column: 1 });
  await expect(evaluateScad(source, { checkParameterRanges: true, maxOutputBytes: 0 })).rejects.toThrow("output byte limit");
  await expect(evaluateScad(source, { checkParameterRanges: false, maxOutputBytes: 0 })).resolves.toMatchObject({ diagnostics: [] });
  const stop = new Error("stop warning");
  await expect(evaluateScad(source, { checkParameterRanges: true, onDiagnostic() { throw stop; } })).rejects.toBe(stop);
  await expect(evaluateScad(source, { checkParameterRanges: 1 as unknown as boolean })).rejects.toThrow("checkParameterRanges must be a boolean");
});
