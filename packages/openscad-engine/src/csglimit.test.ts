import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshVolume } from "./mesh.js";
import references from "./csglimit.native.json" with { type: "json" };

// Recorded against OpenSCAD 2026.11-RC1 with --preview=throwntogether.
// Direct product expansion avoids repeated native rewrite work; differing
// low-limit cutoffs retain both the native and independent expectations.
test.each(references)("bounds normalized preview operations at $limit: $source", async ({ source, limit, limited, independentLimited }) => {
  const diagnostics: string[] = [];
  const model = await buildGeometry((await evaluateScad(source)).scene, {
    preview: "throwntogether", csgLimit: limit, onDiagnostic: diagnostic => diagnostics.push(diagnostic.message)
  });
  expect(diagnostics.some(message => message.includes("Aborting normalization"))).toBe(independentLimited ?? limited);
  if (independentLimited ?? limited) expect(model?.preview.mesh.faces ?? []).toHaveLength(0);
});

test("applies preview limits to ordinary images without changing solid export", async () => {
  const scene = (await evaluateScad("union(){cube();translate([2,0,0])cube();}")).scene;
  const diagnostics: string[] = [];
  expect(await buildGeometry(scene, { preview: true, csgLimit: 0, onDiagnostic: diagnostic => diagnostics.push(diagnostic.message) })).toBeUndefined();
  expect(diagnostics).toEqual(["Normalized tree is growing past 0 elements. Aborting normalization.", "CSG normalization resulted in an empty tree"]);
  const mesh = await buildGeometry(scene, { csgLimit: 0 });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBe(2);
});

test("honors diagnostic handlers and validates normalization limits", async () => {
  const scene = (await evaluateScad("cube();cube();")).scene;
  const stop = new Error("stop diagnostic");
  await expect(buildGeometry(scene, { preview: true, csgLimit: 0, onDiagnostic() { throw stop; } })).rejects.toBe(stop);
  for (const csgLimit of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    await expect(buildGeometry(scene, { csgLimit })).rejects.toThrow("csgLimit must be a nonnegative safe integer");
});

test.each(["cube(true);", "translate(4)cube();", "translate([1,0,0])cube(true);"])("does not duplicate geometry diagnostics while checking previews: %s", async source => {
  const scene = (await evaluateScad(source)).scene, expected: string[] = [], actual: string[] = [];
  await buildGeometry(scene, { preview: true, onDiagnostic: diagnostic => expected.push(diagnostic.message) });
  await buildGeometry(scene, { preview: true, csgLimit: 5, onDiagnostic: diagnostic => actual.push(diagnostic.message) });
  expect(actual).toEqual(expected);
});

test("retains geometry warnings before a normalization failure", async () => {
  const diagnostics: string[] = [];
  await buildGeometry((await evaluateScad("translate(4)cube();cube(2);")).scene, {
    preview: true, csgLimit: 0, onDiagnostic: diagnostic => diagnostics.push(diagnostic.message)
  });
  expect(diagnostics).toEqual([
    "Unable to convert translate(4) parameter to a vec3 or vec2 of numbers",
    "Normalized tree is growing past 0 elements. Aborting normalization.",
    "CSG normalization resulted in an empty tree"
  ]);
});

test("does not duplicate mixed-dimension warnings", async () => {
  const scene = (await evaluateScad("cube();square();")).scene, expected: string[] = [], actual: string[] = [];
  await buildGeometry(scene, { preview: true, onDiagnostic: diagnostic => expected.push(diagnostic.message) });
  await buildGeometry(scene, { preview: true, csgLimit: 1, onDiagnostic: diagnostic => actual.push(diagnostic.message) });
  expect(actual).toEqual(expected);
});

test.each(["#union(){cube();cube(2);}", "%union(){cube();cube(2);}"])("omits an over-limit display tree safely: %s", async source => {
  const scene = (await evaluateScad(source)).scene;
  // Native 2026.11-RC1 crashes for these inputs at zero. Keep the safe outcome.
  const model = await buildGeometry(scene, { preview: "throwntogether", csgLimit: 0 });
  expect(model?.preview.mesh.faces).toHaveLength(0);
  expect(model?.preview.highlights).toHaveLength(0);
  expect(model?.preview.backgrounds).toHaveLength(0);
  expect(await buildGeometry(scene, { preview: true, csgLimit: 0 })).toBeUndefined();
});

test("limits expansion before a large cross product and keeps hard budgets enforced", async () => {
  const scene = (await evaluateScad("intersection(){for(i=[0:15])cube(20+i);for(i=[0:15])cube(30+i);}")).scene;
  const diagnostics: string[] = [];
  const model = await buildGeometry(scene, { preview: "throwntogether", csgLimit: 1, maxOperations: 100_000, onDiagnostic: diagnostic => diagnostics.push(diagnostic.message) });
  expect(model?.preview.mesh.faces).toHaveLength(0);
  expect(diagnostics).toContain("Normalized tree is growing past 1 elements. Aborting normalization.");
  await expect(buildGeometry(scene, { preview: "throwntogether", csgLimit: 0, maxOperations: 0 })).rejects.toThrow("operation limit");
  const stop = new Error("cancel preview"), controller = new AbortController();
  controller.abort(stop);
  await expect(buildGeometry(scene, { preview: true, csgLimit: 0, signal: controller.signal })).rejects.toBe(stop);
});
