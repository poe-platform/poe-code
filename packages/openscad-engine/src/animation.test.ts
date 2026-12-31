import { expect, test } from "vitest";
import { evaluateScad } from "./index.js";

// Recorded OpenSCAD 2026.11-RC1 --animate 4 values, before the endpoint at 1.
test.each([0, 0.25, 0.5, 0.75])("evaluates an animation frame at time %s", async time => {
  const result = await evaluateScad("function current()=$t;module part(){echo($t);cube(1+$t);}echo(current());part();", { time });
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${time}`, `ECHO: ${time}`]);
  expect(result.scene[0]?.parameters.size).toBe(1 + time);
});

test("defaults animation time to zero and permits source and explicit overrides", async () => {
  expect((await evaluateScad("echo($t);")).echoes[0]?.text).toBe("ECHO: 0");
  expect((await evaluateScad("$t=0.9;echo($t);", { time: 0.25 })).echoes[0]?.text).toBe("ECHO: 0.9");
  expect((await evaluateScad("$t=0.9;echo($t);", { time: 0.25, defines: { $t: 0.5 } })).echoes[0]?.text).toBe("ECHO: 0.5");
  expect((await evaluateScad("$t=0.9;echo($t);", { time: 0.25, defines: { $t: 0.5 }, definitions: "$t=0.75;" })).echoes[0]?.text).toBe("ECHO: 0.75");
});

test.each([NaN, Infinity, -Infinity])("rejects nonfinite animation time %s", async time => {
  await expect(evaluateScad("", { time })).rejects.toThrow("time must be finite");
});
