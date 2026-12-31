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
