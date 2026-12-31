import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";
import native from "./version.native.json" with { type: "json" };

test.each(native.cases)("matches native version functions: $source", async row => {
  const records: string[] = [];
  await evaluateScad(row.source, {
    onEcho(echo) { records.push(echo.text); },
    onDiagnostic(diagnostic) { records.push(diagnostic.message); }
  });
  expect(records).toEqual(row.records);
});

test("retains all numeric components in version_num arithmetic", async () => {
  const result = await evaluateScad("echo(version_num([2021,1,2])-20210100);");
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 2"]);
});

test("rejects nonnumeric version components deterministically", async () => {
  const result = await evaluateScad('echo(version_num(["2021",1]),version_num([2021,true]));');
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: undef, undef"]);
});
