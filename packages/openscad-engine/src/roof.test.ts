import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume, renderImage } from "./index.js";
import native from "./roof.native.json" with { type: "json" };

test.each(native.cases)("constructs a roof matching native $name", async fixture => {
  const diagnostics: string[] = [];
  const evaluated = await evaluateScad(fixture.source);
  const mesh = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic.message) });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh) / fixture.volume).toBeCloseTo(1, 6);
  const bounds = meshBounds(mesh);
  for (const side of ["min", "max"] as const) for (const axis of [0,1,2]) expect((bounds[side][axis]! - fixture.bounds[side][axis]!) / Math.max(...fixture.bounds.max.map((v, i) => v - fixture.bounds.min[i]!))).toBeCloseTo(0, 6);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = `${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(balance => balance !== 0)).toEqual([]);
  expect((await renderImage(mesh, { width: 24, height: 24 })).pixels).toHaveLength(24 * 24 * 4);
  if (fixture.name === "invalid") expect(diagnostics).toContain("Unknown roof method 'wrong'. Using 'voronoi'.");
});


test.each(["straight", "voronoi"])("bounds work and allocations for %s roofs", async method => {
  const { scene } = await evaluateScad(`roof(method="${method}",$fn=1000000000)polygon([[0,0],[10,0],[10,4],[4,4],[4,10],[0,10]]);`);
  await expect(buildGeometry(scene, { maxOperations: 500 })).rejects.toThrow("geometry operation limit exceeded");
  await expect(buildGeometry(scene, { maxVertices: 100 })).rejects.toThrow("geometry vertex limit exceeded");
});

test("interrupts roof construction while it is generating geometry", async () => {
  const { scene } = await evaluateScad('roof($fn=1000000000)polygon([[0,0],[10,0],[10,4],[4,4],[4,10],[0,10]]);');
  const controller = new AbortController(), reason = new Error("cancel roof");
  const pending = buildGeometry(scene, { signal: controller.signal });
  queueMicrotask(() => controller.abort(reason));
  await expect(pending).rejects.toBe(reason);
});

test("ignores 3D roof children and preserves surrounding geometry", async () => {
  const diagnostics: string[] = [];
  const { scene } = await evaluateScad('roof(){cube();square(10);}');
  const mesh = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d.message) });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(1000 / 6, 8);
  expect(diagnostics).toEqual(["Ignoring 3D child object for 2D operation"]);
  expect(await buildGeometry((await evaluateScad('roof()cube();')).scene)).toBeUndefined();
  expect(await buildGeometry((await evaluateScad('roof()square(0);')).scene)).toEqual({ dimension: 3, vertices: [], faces: [] });
});


test.each(["straight", "voronoi"])("constructs separate roof components within a shared budget (%s)", async method => {
  const { scene } = await evaluateScad(`roof("${method}")for(x=[0:19])translate([x*8,0])square(4);`);
  const mesh = await buildGeometry(scene, { maxOperations: 100000, maxFaces: 20000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(20 * 64 / 6, 8);
});

test.each(["straight", "voronoi"])("keeps nested islands separate from surrounding holes (%s)", async method => {
  const profile = 'difference(){square(12);translate([2,2])square(8);}translate([4,4])square(4);';
  const mesh = await buildGeometry((await evaluateScad(`roof("${method}"){${profile}}`)).scene);
  const outer = await buildGeometry((await evaluateScad(`roof("${method}")difference(){square(12);translate([2,2])square(8);}`)).scene);
  if (mesh?.dimension !== 3 || outer?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(meshVolume(outer) + 64 / 6, 8);
});


// Supply the bundled glyph outline as a polygon to native OpenSCAD so its
// font loader version cannot alter the roof comparison (see roof.native.json).
test.each(["straight", "voronoi"])("bevels text with %s roofs within a shared geometry budget", async method => {
  const { scene } = await evaluateScad(`roof("${method}")text("B",size=2);`);
  const mesh = await buildGeometry(scene, { maxFaces: 10000, maxOperations: 3000000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(native.cases.find(c => c.name === `outlined-B-${method}`)!.volume, 6);
});

test("prunes unreachable boundaries when constructing a curved letter roof", async () => {
  const { scene } = await evaluateScad('roof()text("B",size=2);');
  const mesh = await buildGeometry(scene, { maxOperations: 600000 });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(native.cases.find(c => c.name === "outlined-B-voronoi")!.volume, 6);
});
