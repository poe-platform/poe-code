import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./unknown-functions.native.json" with { type: "json" };

for (const hard of [false, true]) test.each(native.cases)(`matches recorded native $name (hard=${hard})`, async row => {
  const records: string[] = [], stop = new Error("stop at warning");
  const evaluation = evaluateScad(row.source, {
    onEcho(echo) { records.push(echo.text); },
    onDiagnostic(diagnostic) {
      records.push(diagnostic.message);
      if (hard) throw stop;
    }
  });
  const firstWarning = row.records.findIndex(record => !record.startsWith("ECHO:"));
  if (hard && firstWarning !== -1) await expect(evaluation).rejects.toBe(stop);
  else {
    const result = await evaluation;
    expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(row.records.filter(record => !record.startsWith("ECHO:")));
  }
  expect(records).toEqual(hard && firstWarning !== -1 ? row.records.slice(0, firstWarning + 1) : row.records);
});

test("attributes the warning to the missing callee in a tail call", async () => {
  const result = await evaluateScad('function wrap() =\n  absent();\necho(wrap());', { filename: "main.scad" });
  expect(result.diagnostics).toEqual([{
    severity: "warning", message: "Ignoring unknown function 'absent'",
    location: { file: "main.scad", offset: 20, line: 2, column: 3 }
  }]);
});

test("preserves builtin, lexical, function-valued and computed callee resolution", async () => {
  const result = await evaluateScad(`
    function outer(x)=x+1;
    f=function(x) x*2;
    module show() {
      function local(x)=outer(x);
      echo(local(2), f(3), abs(-4), [f][0](5));
    }
    show();
  `);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 3, 6, 4, 10"]);
});
