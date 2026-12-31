import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshVolume } from "./mesh.js";
import native from "./range.native.json" with { type: "json" };
import infinite from "./range-infinity.native.json" with { type: "json" };

// Recorded with OpenSCAD 2021.01 and 2026.11-RC1.
test.each([
  ["[1:-1:3]", 0, "begin is smaller than the end, but step is negative"],
  ["[3:-1:1]", 3, undefined],
  ["[1:-1:1]", 1, undefined],
  ["[1:1:3]", 3, undefined],
  ["[3:1:1]", 0, "begin is greater than the end, but step is positive"],
  ["[1:1:1]", 1, undefined]
])("matches native range direction diagnostics for %s", async (range, count, warning) => {
  const result = await evaluateScad(`echo(len([for(x=${range})x]));cube(1);`);
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${count}`]);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual(warning ? [warning] : []);
});

test.each(native)("matches native floating range $range", async ({ range, count }) => {
  const result = await evaluateScad(`echo(len([for (x = ${range}) x]));`);
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${count}`]);
});

test("uses the same range cardinality for module loops and each expansion", async () => {
  const result = await evaluateScad(`
    range = [(90-34.16*2)/3+34.16/2:34.16+(90-34.16*2)/3:2*(90-34.16*2)/3+34.16+34.16/2];
    for (y = range) translate([0,y,0]) cube();
    echo(len([each range]));
  `);
  expect(result.scene).toHaveLength(1);
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: 1"]);
});

test("keeps equal endpoints and bounds overflowing finite ranges", async () => {
  const result = await evaluateScad('echo([each [2:-0.1:2]], [each [0:-1:0]]);');
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: [2], [0]"]);
  const reversed = await evaluateScad('echo([each [1e-300:1e300:0]], [each [0:-1e300:1e-300]]);');
  expect(reversed.echoes.map(echo => echo.text)).toEqual(["ECHO: [], []"]);
  await expect(evaluateScad('echo([for (x = [0:1e-300:1e300]) x]);', { maxSteps: 100 })).rejects.toThrow("step limit");
});

test.each(infinite)("matches native nonfinite range $range", async ({ range, values }) => {
  const result = await evaluateScad(`echo([each ${range}], [for (x = ${range}) x]); for (x = ${range}) cube();`);
  const expected = "[" + values.join(", ") + "]";
  expect(result.echoes.map(echo => echo.text)).toEqual([`ECHO: ${expected}, ${expected}`]);
  const mesh = await buildGeometry(result.scene);
  expect(mesh?.dimension === 3 ? meshVolume(mesh) : 0).toBeCloseTo(values.length, 12);
});
