import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import references from "./quality-parameters.native.json" with { type: "json" };

// Native 2026.11-RC1 CSG export: quality warnings precede range warnings and
// child evaluation, independently of the optional range-check setting.
test.each(references)("reports quality diagnostics: $source", async ({ source, checkParameterRanges, events }) => {
  const actual: string[] = [];
  await evaluateScad(source, {
    checkParameterRanges,
    onDiagnostic: diagnostic => actual.push("WARNING: " + diagnostic.message),
    onEcho: echo => actual.push(echo.text)
  });
  expect(actual).toEqual(events);
});

test.each(["sphere();", "circle();", "cylinder();", "linear_extrude(2)square();", "rotate_extrude()square();", "offset(1)square();", "text(\"a\");", "import(\"missing.stl\");"])("normalizes scene quality for %s", async source => {
  const result = await evaluateScad("$fn=-1;$fs=0;$fa=0;" + source);
  expect(result.scene[0]?.parameters).toMatchObject({ $fn: 0, $fs: 0.01, $fa: 0.01 });
});

test("normalizing scene quality preserves raw child and caller dynamic values", async () => {
  const result = await evaluateScad("$fn=-2;linear_extrude(2,$fn=-1){echo($fn);circle();}echo($fn);");
  expect(result.echoes.map(echo => echo.text)).toEqual(["ECHO: -1", "ECHO: -2"]);
  expect(result.scene[0]?.parameters.$fn).toBe(0);
  expect(result.scene[0]?.children[0]?.parameters.$fn).toBe(0);
});

test.each(["undef", "true", "false", "\"x\"", "[]", "[1]"])("converts nonnumeric quality %s without coercion", async value => {
  const result = await evaluateScad(`sphere($fn=${value},$fs=${value},$fa=${value});`);
  expect(result.scene[0]?.parameters).toMatchObject({ $fn: 0, $fs: 0.01, $fa: 0.01 });
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual([
    "$fs too small - clamping to 0.010000", "$fa too small - clamping to 0.010000"
  ]);
});

test.each(["0/0", "1/0"])("retains nonfinite numeric quality %s", async value => {
  const result = await evaluateScad(`sphere($fn=${value},$fs=${value},$fa=${value});`);
  const expected = value === "0/0" ? NaN : Infinity;
  expect(result.scene[0]?.parameters).toMatchObject({ $fn: expected, $fs: expected, $fa: expected });
  expect(result.diagnostics).toEqual([]);
});

test.each(["sphere(.01);", "circle(.01);", "cylinder(r=.01);", "linear_extrude(2)square();", "rotate_extrude()square(.01);", "offset(.01)square(.01);", "text(\"a\",size=.01);"])("clamping preserves geometry for %s", async source => {
  const actual = await evaluateScad("$fn=-1;$fa=0;$fs=0;" + source);
  const expected = await evaluateScad("$fn=0;$fa=.01;$fs=.01;" + source);
  expect(await buildGeometry(actual.scene)).toEqual(await buildGeometry(expected.scene));
});

test("quality warnings preserve source locations and respect output limits and callbacks", async () => {
  const source = "\nsphere($fn=-1);";
  const result = await evaluateScad(source, { filename: "/model.scad" });
  expect(result.diagnostics[0]?.location).toMatchObject({ file: "/model.scad", line: 2, column: 1 });
  await expect(evaluateScad(source, { maxOutputBytes: 0 })).rejects.toThrow("output byte limit");
  const stop = new Error("stop quality warning");
  await expect(evaluateScad(source, { onDiagnostic() { throw stop; } })).rejects.toBe(stop);
});
