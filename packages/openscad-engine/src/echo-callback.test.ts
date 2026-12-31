import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";

test("reports completed echoes before a diagnostic callback stops evaluation", async () => {
  const records: string[] = [], stop = new Error("stop at warning");
  await expect(evaluateScad('echo("BEFORE"); echo(missing_value); echo("AFTER"); assert(false);', {
    onEcho(echo) { records.push(echo.text); },
    onDiagnostic(diagnostic) { records.push(diagnostic.message); throw stop; }
  })).rejects.toBe(stop);
  expect(records).toEqual(['ECHO: "BEFORE"', 'Ignoring unknown variable "missing_value"']);
});

test("reports each completed echo once and preserves the evaluation result", async () => {
  const echoes: string[] = [];
  const result = await evaluateScad('echo("FIRST"); x = echo("EXPRESSION") 1; echo(x);', {
    onEcho(echo) { echoes.push(echo.text); }
  });
  expect(echoes).toEqual(result.echoes.map(echo => echo.text));
  expect(echoes).toHaveLength(3);
});

test("does not report echoes that exceed the output limit", async () => {
  const echoes: string[] = [];
  await expect(evaluateScad('echo("TOO LONG");', {
    maxOutputBytes: 6, onEcho(echo) { echoes.push(echo.text); }
  })).rejects.toThrow("output byte limit exceeded");
  expect(echoes).toEqual([]);
});
