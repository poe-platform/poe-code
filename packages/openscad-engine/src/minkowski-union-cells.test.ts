import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { GeometryBudget } from "./geometry-budget.js";
import { triangleCross } from "./mesh.js";
import { triangulateFace } from "./topology.js";
import reference from "./minkowski-union-cells.native.json" with { type: "json" };

// Recorded OpenSCAD 2026.11-RC1 OFF geometry. The first case exceeded two
// million operations when the union boundary was repartitioned into cells.
test.each(reference)("expands $name using its existing solid partitions", async row => {
  const scene = (await evaluateScad(row.source)).scene;
  const mesh = await buildGeometry(scene, { maxOperations: row.name === "rotated" ? 700_000 : 200_000 });
  if (mesh?.dimension !== 3) throw new Error("Expected expanded solid");
  expect(Math.abs(meshVolume(mesh) / row.volume - 1)).toBeLessThan(2e-5);
  const bounds = meshBounds(mesh);
  for (const side of ["min", "max"] as const) for (const axis of [0, 1, 2] as const)
    expect(bounds[side][axis]).toBeCloseTo(row.bounds[side][axis]!, 4);
  const budget = new GeometryBudget({}), edges = new Map<string, number>();
  let area = 0;
  for (const face of mesh.faces) {
    const task = triangulateFace(mesh, face, budget);
    let step = task.next();
    while (!step.done) step = task.next();
    for (const triangle of step.value) {
      const [a, b, c] = triangle.vertices.map(index => mesh.vertices[index]!);
      area += Math.hypot(...triangleCross(a!, b!, c!)) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(Math.abs(area / row.area - 1)).toBeLessThan(2e-5);
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
});

test("keeps expansion bounded and cancellable after retaining union members", async () => {
  const scene = (await evaluateScad(reference[0]!.source)).scene;
  await expect(buildGeometry(scene, { maxOperations: 10_000 })).rejects.toThrow("geometry operation limit exceeded");
  await expect(buildGeometry(scene, { maxVertices: 2_000 })).rejects.toThrow("geometry vertex limit exceeded");
  const controller = new AbortController(), reason = new Error("stop expansion");
  const pending = buildGeometry(scene, { signal: controller.signal });
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  const recovered = await buildGeometry(scene, { maxOperations: 200_000 });
  if (recovered?.dimension !== 3) throw new Error("Expected expanded solid");
  expect(Math.abs(meshVolume(recovered) / reference[0]!.volume - 1)).toBeLessThan(2e-5);
});
