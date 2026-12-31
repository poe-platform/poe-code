import { expect, test } from "vitest";
import { extractParameters } from "./index.js";
import native from "./parameters.native.json" with { type: "json" };

test.each(native.cases)("extracts native customizer metadata: $name", async fixture => {
  expect(await extractParameters(fixture.source, {
    filename: fixture.filename ?? fixture.name + ".scad",
    ...(fixture.definitions !== undefined ? { definitions: fixture.definitions } : {})
  })).toEqual(fixture.expected);
});

test("uses a supplied title and preserves customizer values without losing annotations", async () => {
  expect(await extractParameters('width=10; // [1:2:30]\n', { title: "A bracket", values: { width: 22 } })).toEqual({
    title: "A bracket", parameters: [{ name: "width", group: "Parameters", type: "number", initial: 22, min: 1, max: 30, step: 2 }]
  });
});

// Recorded OpenSCAD 2026.11-RC1: [10] exposes min: 0 but accepts negative presets.
test.each([
  { declared: 2, saved: -3, upperOnly: -3.0, bounded: 0.0 },
  { declared: 2, saved: 0, upperOnly: 0.0, bounded: 0.0 },
  { declared: 2, saved: 4, upperOnly: 4.0, bounded: 4.0 },
  { declared: 2, saved: 20, upperOnly: 10.0, bounded: 10.0 },
  { declared: [2,3], saved: [-3,-2], upperOnly: [-3.0,-2.0], bounded: [0.0,0.0] },
  { declared: [2,3], saved: [0,1], upperOnly: [0.0,1.0], bounded: [0.0,1.0] },
  { declared: [2,3], saved: [4,5], upperOnly: [4.0,5.0], bounded: [4.0,5.0] },
  { declared: [2,3], saved: [20,21], upperOnly: [10.0,10.0], bounded: [10.0,10.0] },
  { declared: [2,3,4,5], saved: [-3,-2,-1,0], upperOnly: [-3.0,-2.0,-1.0,0.0], bounded: [0.0,0.0,0.0,0.0] },
  { declared: [2,3,4,5], saved: [0,1,2,3], upperOnly: [0.0,1.0,2.0,3.0], bounded: [0.0,1.0,2.0,3.0] },
  { declared: [2,3,4,5], saved: [4,5,6,7], upperOnly: [4.0,5.0,6.0,7.0], bounded: [4.0,5.0,6.0,7.0] },
  { declared: [2,3,4,5], saved: [20,21,22,23], upperOnly: [10.0,10.0,10.0,10.0], bounded: [10.0,10.0,10.0,10.0] }
])("preserves native saved bounds: $declared -> $saved", async ({ declared, saved, upperOnly, bounded }) => {
  for (const [annotation, expected] of [["[10]", upperOnly], ["[0:10]", bounded]] as const) {
    expect(await extractParameters(`size=${JSON.stringify(declared)}; // ${annotation}\necho(size);\n`, {
      filename: "main.scad", values: { size: saved }
    })).toEqual({ title: "main", parameters: [
      { name: "size", group: "Parameters", type: "number", initial: expected, min: 0, max: 10, step: 1 }
    ] });
  }
});

// Recorded OpenSCAD 2026.11-RC1: the metadata zero in [10] is not a declared minimum.
test.each([
  { declared: -2, saved: 4 },
  { declared: [-2, 3], saved: [4, 5] }
])("accepts negative upper-only defaults without diagnostics: $declared", async ({ declared, saved }) => {
  for (const values of [undefined, {}, { size: saved }]) {
    const diagnostics: unknown[] = [];
    expect(await extractParameters(`size=${JSON.stringify(declared)}; // [10]\necho(size);\n`, {
      filename: "main.scad", ...(values ? { values } : {}), onDiagnostic: diagnostic => diagnostics.push(diagnostic)
    })).toEqual({ title: "main", parameters: [
      { name: "size", group: "Parameters", type: "number", initial: values?.size ?? declared, min: 0, max: 10, step: 1 }
    ] });
    expect(diagnostics).toEqual([]);
  }
});

test.each([
  { declared: -2, range: "[0:10]", min: -2, max: 10, warning: "below the declared minimum 0" },
  { declared: [-2, 3], range: "[0:10]", min: -2, max: 10, warning: "below the declared minimum 0" },
  { declared: 12, range: "[10]", min: 0, max: 12, warning: "above the declared maximum 10" },
  { declared: [2, 12], range: "[10]", min: 0, max: 12, warning: "above the declared maximum 10" }
])("retains declared bound warnings: $declared $range", async ({ declared, range, min, max, warning }) => {
  const diagnostics: { message: string }[] = [];
  const schema = await extractParameters(`size=${JSON.stringify(declared)}; // ${range}\n`, {
    onDiagnostic: diagnostic => diagnostics.push(diagnostic)
  });
  expect(schema.parameters?.[0]).toMatchObject({ initial: declared, min, max });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]?.message).toContain(warning);
});

test("reports adjusted bounds through source-located diagnostics", async () => {
  const diagnostics: { message: string; location: { file: string; line: number } }[] = [];
  await extractParameters('a=-2; // [0:10]\n', { filename: "parameters.scad", onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]?.message).toContain('value -2 is below the declared minimum 0');
  expect(diagnostics[0]?.location).toMatchObject({ file: "parameters.scad", line: 1 });
});

test("retains parsing and annotation limits and cancellation", async () => {
  await expect(extractParameters("x=1;", { maxSourceBytes: 3 })).rejects.toThrow("source byte limit");
  await expect(extractParameters("x=1;", { maxNodes: 0 })).rejects.toThrow("node limit");
  await expect(extractParameters('x=1; // [' + Array.from({ length: 100 }, (_, i) => i).join(',') + ']\n', { maxNodes: 20 })).rejects.toThrow("customizer option limit");
  const reason = new Error("cancel parameters");
  await expect(extractParameters("x=1;", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

test("preserves cancellation triggered by a diagnostic callback", async () => {
  const controller = new AbortController(), reason = new Error("stop parameter diagnostics");
  await expect(extractParameters("a=-2; // [0:10]", { signal: controller.signal, onDiagnostic() { controller.abort(reason); } })).rejects.toBe(reason);
});

test("applies typed saved values within declared bounds and choices", async () => {
  const result = await extractParameters('a=2; // [0:5]\nb="cat"; // [cat,dog]\nc=[1,2]; // [0:10]\nflag=true;\n', { values: { a: 99, b: "bird", c: [-3,12], flag: false } });
  expect(result.parameters?.map(parameter => parameter.initial)).toEqual([5, "cat", [0,10], false]);
});

test("SDK declarations replace annotations while explicit source definitions take precedence", async () => {
  const source = "size=2; // [1:5]\n";
  expect((await extractParameters(source, { defines: { size: 8, extra: true } })).parameters).toEqual([
    { name: "size", group: "Parameters", type: "number", initial: 8, step: 1 },
    { name: "extra", group: "Parameters", type: "boolean", initial: true }
  ]);
  expect((await extractParameters(source, { defines: { size: 8 }, definitions: "size=3;" })).parameters?.[0]?.initial).toBe(3);
  expect((await extractParameters('size=2;\nmodule model() {}', { defines: { size: 8 } })).parameters).toBeUndefined();
  await expect(extractParameters("", { defines: { a: 1, b: 2, c: 3 }, maxNodes: 2 })).rejects.toThrow("customizer parameter limit");
});
