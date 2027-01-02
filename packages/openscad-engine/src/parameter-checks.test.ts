import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import references from "./parameter-checks.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1 --check-parameters=true/false.
test.each(references)("checks user parameters=$checkParameters: $source", async ({ source, checkParameters, echoes, warnings }) => {
  const result = await evaluateScad(source, { checkParameters });
  expect(result.echoes.map(echo => echo.text)).toEqual(echoes);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(warnings);
});

test("keeps user parameter checks enabled by default and validates the option", async () => {
  expect((await evaluateScad("module m(){}m(1);")).diagnostics[0]?.message).toBe("Too many unnamed arguments supplied");
  await expect(evaluateScad("cube();", { checkParameters: 0 as unknown as boolean })).rejects.toThrow("checkParameters must be a boolean");
});

test("suppressed parameter warnings do not use the output budget or call the diagnostic handler", async () => {
  const source = "module m(){}m(extra=1);";
  const onDiagnostic = (): void => { throw new Error("stop warning"); };
  await expect(evaluateScad(source, { checkParameters: false, maxOutputBytes: 0, onDiagnostic })).resolves.toMatchObject({ diagnostics: [] });
  await expect(evaluateScad(source, { checkParameters: true, onDiagnostic })).rejects.toThrow("stop warning");
  await expect(evaluateScad("module m(a){}m(a=1,a=2);", { checkParameters: false, onDiagnostic })).rejects.toThrow("stop warning");
});
