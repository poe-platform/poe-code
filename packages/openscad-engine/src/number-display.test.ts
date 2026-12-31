import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import native from "./number-display.native.json" with { type: "json" };

test.each(native.cases)("matches native numeric display: $value", async row => {
  const result = await evaluateScad(row.source);
  expect(result.diagnostics).toEqual([]);
  expect(result.echoes.map(echo => echo.text + "\n").join("")).toBe(row.output);
});

test("shares numeric display between model labels, containers and function source", async () => {
  const result = await evaluateScad('text(str(1e6)); echo([1e6], object(n=1e6), function(n=1e6) n+1e-6);');
  expect(result.scene[0]?.parameters.text).toBe("1e+6");
  expect(result.echoes[0]?.text).toBe("ECHO: [1e+6], { n : 1e+6 }, function(n = 1e+6) (n + 1e-6)");
});
