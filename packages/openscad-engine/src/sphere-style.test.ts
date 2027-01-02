import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshBounds, meshVolume } from "./index.js";
import references from "./sphere-style.native.json" with { type: "json" };
import operations from "./sphere-style-csg.native.json" with { type: "json" };

// Full OFF meshes recorded with OpenSCAD 2026.11-RC1. Compare connectivity as
// well as coordinates: volume alone cannot distinguish different subdivisions.
test.each(references)("builds native octahedral sphere mesh: $source", async ({ source, vertices, faces }) => {
  const evaluated = await evaluateScad(source), mesh = await buildGeometry(evaluated.scene);
  expect(evaluated.diagnostics).toEqual([]);
  if (mesh?.dimension !== 3) throw new Error("Expected sphere mesh");
  expect(mesh.vertices).toHaveLength(vertices.length);
  expect(mesh.faces).toHaveLength(faces.length);
  // Native OFF coordinates have six significant decimal digits.
  const mapping = mesh.vertices.map(point => vertices.findIndex(reference => reference.every((value, axis) => Math.abs(value - point[axis]!) < 5e-6)));
  expect(mapping.every(index => index >= 0)).toBe(true);
  expect(new Set(mapping).size).toBe(vertices.length);
  function cycle(face: number[]): string {
    const start = face.indexOf(Math.min(...face));
    return [...face.slice(start), ...face.slice(0, start)].join(",");
  }
  expect(mesh.faces.map(face => cycle(face.vertices.map(index => mapping[index]!))).sort()).toEqual(faces.map(cycle).sort());
  expect(meshVolume(mesh)).toBeGreaterThan(0);
  expect(meshBounds(mesh)).toEqual({
    min: [0, 1, 2].map(axis => Math.min(...vertices.map(vertex => vertex[axis]!))),
    max: [0, 1, 2].map(axis => Math.max(...vertices.map(vertex => vertex[axis]!)))
  });
});

test.each(operations)("combines octahedral spheres: $source", async ({ source, volume, bounds }) => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected solid");
  expect(Math.abs(meshVolume(mesh) / volume - 1)).toBeLessThan(1e-5);
  const actual = meshBounds(mesh), edges = new Map<string, number>();
  for (const key of ["min", "max"] as const) for (let axis = 0; axis < 3; axis++) expect(actual[key][axis]).toBeCloseTo(bounds[key][axis]!, 4);
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});

test.each([
  ["r=3,style=\"octa\"", 3], ["d=6,style=\"octa\"", 3], ["1,undef,\"octa\"", 1]
])("accepts octahedral radii and positional style: %s", async (parameters, radius) => {
  const { scene, diagnostics } = await evaluateScad(`sphere(${parameters},$fn=4);`), mesh = await buildGeometry(scene);
  expect(diagnostics).toEqual([]);
  if (mesh?.dimension !== 3) throw new Error("Expected sphere mesh");
  expect(meshVolume(mesh)).toBeCloseTo(4 / 3 * Number(radius) ** 3, 10);
  expect(await exportCsg(scene)).toContain('style = "octa"');
});

test.each(["undef", '"orig"'])("preserves original sphere geometry for style %s", async style => {
  const a = await evaluateScad(`sphere(2,$fn=12,style=${style});`), b = await evaluateScad("sphere(2,$fn=12);");
  expect(a.diagnostics).toEqual([]);
  expect(await buildGeometry(a.scene)).toEqual(await buildGeometry(b.scene));
});

test.each([
  ['"x"', 'sphere(style="x") is not "orig" or "octa", using "orig"'],
  ['"OCTA"', 'sphere(style="OCTA") is not "orig" or "octa", using "orig"'],
  ['""', 'sphere(style="") is not "orig" or "octa", using "orig"'],
  ["true", "sphere(..., style=true) Invalid type: expected string, found bool"],
  ["1", "sphere(..., style=1) Invalid type: expected string, found number"],
  ["[]", "sphere(..., style=[]) Invalid type: expected string, found vector"]
])("warns and falls back for sphere style %s", async (style, message) => {
  const result = await evaluateScad(`sphere(style=${style});`);
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual([message]);
  expect(result.scene[0]?.parameters.style).toBe("orig");
});

test("style validation follows quality and optional range diagnostics", async () => {
  const result = await evaluateScad('sphere(style="x",$fn=-1,r=-1);', { checkParameterRanges: true });
  expect(result.diagnostics.map(diagnostic => diagnostic.message)).toEqual([
    "$fn negative - setting to 0", "sphere(..., r=-1) argument must be greater than zero",
    'sphere(style="x") is not "orig" or "octa", using "orig"'
  ]);
});

test("octahedral spheres retain bounded allocation, work and cancellation", async () => {
  const { scene } = await evaluateScad('sphere(style="octa",$fn=4);');
  await expect(buildGeometry(scene, { maxVertices: 5 })).rejects.toThrow("vertex limit");
  await expect(buildGeometry(scene, { maxFaces: 7 })).rejects.toThrow("face limit");
  await expect(buildGeometry(scene, { maxOperations: 0 })).rejects.toThrow("operation limit");
  const huge = await evaluateScad('sphere(style="octa",$fn=1e100);');
  await expect(buildGeometry(huge.scene)).rejects.toThrow("vertex limit");
  const controller = new AbortController(), reason = new Error("cancel octahedral sphere");
  controller.abort(reason);
  await expect(buildGeometry(scene, { signal: controller.signal })).rejects.toBe(reason);
  const active = new AbortController(), large = await evaluateScad('sphere(style="octa",$fn=128);');
  const running = buildGeometry(large.scene, { signal: active.signal });
  active.abort(reason);
  await expect(running).rejects.toBe(reason);
});
