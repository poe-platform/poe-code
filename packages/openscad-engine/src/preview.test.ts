import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";

test("keeps the programmatic preview default false", async () => {
  const result = await evaluateScad("echo($preview);");
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: false"]);
});

test.each([false, true])("uses preview=%s in direct and module evaluation", async preview => {
  const result = await evaluateScad("echo($preview); module probe() { echo($preview); } probe();", { preview });
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${preview}`, `ECHO: ${preview}`]);
  expect(result.diagnostics).toEqual([]);
});

test.each([false, true])("allows source and programmatic defines to override preview=%s", async preview => {
  const source = await evaluateScad(`$preview = ${!preview}; echo($preview);`, { preview });
  expect(source.echoes.map(echo => echo.text)).toEqual([`ECHO: ${!preview}`]);
  expect(source.diagnostics).toEqual([]);
  const defined = await evaluateScad("echo($preview);", { preview, defines: { $preview: !preview } });
  expect(defined.echoes.map(echo => echo.text)).toEqual([`ECHO: ${!preview}`]);
});
