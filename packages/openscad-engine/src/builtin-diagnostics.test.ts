import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./builtin-diagnostics.native.json" with { type: "json" };

// Captured from OpenSCAD 2026.11-RC1. Diagnostics precede their expression's echo.
test.each(native)("matches builtin diagnostics for $expression", async ({ expression, output }) => {
  const messages: string[] = [];
  await evaluateScad(`echo(${expression});cube();`, { filename: "warnings.scad",
    onDiagnostic(diagnostic) { messages.push(`${diagnostic.severity.toUpperCase()}: ${diagnostic.message} in file ${diagnostic.location.file}, line ${diagnostic.location.line}`); },
    onEcho(echo) { messages.push(echo.text); }
  });
  expect(messages.join("\n") + "\n").toBe(output);
});

test("builtin warnings participate in output budgets and caller failure policies", async () => {
  await expect(evaluateScad("echo(pow(1));", { maxOutputBytes: 1 })).rejects.toThrow("output byte limit exceeded");
  const reason = new Error("reject the first warning");
  await expect(evaluateScad("echo(pow(1));cube();", { onDiagnostic() { throw reason; } })).rejects.toBe(reason);
});
