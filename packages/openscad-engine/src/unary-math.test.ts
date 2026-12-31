import { expect, test } from "vitest";
import { evaluateScad, type Diagnostic } from "./index.js";
import native from "./unary-math.native.json" with { type: "json" };

// Recorded with OpenSCAD 2021.01 and 2026.11-RC1; warning text follows 2026.
for (const { function: name, echoes } of native.numericControls) {
  test.each(native.invalidArguments)(`${name}($arguments) warns and retains undef`, async row => {
    const diagnostics: Diagnostic[] = [], events: string[] = [];
    const source = `\necho(${name}(\n${row.arguments}));cube(1);`;
    const result = await evaluateScad(source, {
      filename: "/main.scad",
      onDiagnostic(diagnostic) { diagnostics.push(diagnostic); events.push("warning"); },
      onEcho(echo) { events.push(echo.text); }
    });
    expect(result.diagnostics).toEqual([{
      severity: "warning", message: `${name}() ${row.warning}`,
      location: { file: "/main.scad", offset: 6, line: 2, column: 6 }
    }]);
    expect(diagnostics).toEqual(result.diagnostics);
    expect(events).toEqual(["warning", "ECHO: undef"]);
    expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: undef"]);
    expect(result.scene).toHaveLength(1);
  });

  test(`${name} preserves numeric and domain results without warnings`, async () => {
    const diagnostics: Diagnostic[] = [];
    const result = await evaluateScad(native.numericArguments.map(value => `echo(${name}(${value}));`).join("\n"), {
      onDiagnostic(diagnostic) { diagnostics.push(diagnostic); }
    });
    expect(result.echoes.map(echo => echo.text)).toEqual(echoes);
    expect(result.diagnostics).toEqual([]);
    expect(diagnostics).toEqual([]);
  });
}

test("locates nested unary warnings at each call in an included file", async () => {
  const result = await evaluateScad('include <math.scad>', {
    filename: "/main.scad",
    readFile: async () => new TextEncoder().encode('echo(abs(\n  sqrt("x")\n));')
  });
  expect(result.diagnostics.map(({ message, location }) => ({ name: message.split("()")[0], location }))).toEqual([
    { name: "sqrt", location: { file: "/math.scad", offset: 12, line: 2, column: 3 } },
    { name: "abs", location: { file: "/math.scad", offset: 5, line: 1, column: 6 } }
  ]);
});

test("charges unary argument warnings to the diagnostic output budget", async () => {
  await expect(evaluateScad('echo(abs("x"));', { maxOutputBytes: 20 })).rejects.toThrow("output byte limit exceeded");
});
