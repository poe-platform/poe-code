import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, summarizeGeometry } from "./index.js";
import native from "./summary.native.json" with { type: "json" };

// Recorded with OpenSCAD 2026.11-RC1 using --summary geometry --summary bounding-box.
test.each(native)("summarizes $name", async ({ source, geometry: expected }) => {
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  expect(await summarizeGeometry(geometry)).toMatchObject(expected);
});

test("summaries describe the supplied mesh and retain its coordinates", async () => {
  const geometry = await buildGeometry((await evaluateScad("cube([2,3,4]);")).scene);
  const before = structuredClone(geometry);
  expect(await summarizeGeometry(geometry)).toMatchObject({ dimensions: 3, vertices: 8, facets: 6, triangular: false });
  expect(geometry).toEqual(before);
  expect(await summarizeGeometry(undefined)).toBeUndefined();
  expect(await summarizeGeometry({ dimension: 2, contours: [] })).toEqual({ dimensions: 2, contours: 0, convex: false });
});

test("bounds summary inspection and preserves cancellation reasons", async () => {
  const geometry = await buildGeometry((await evaluateScad("cube();")).scene);
  await expect(summarizeGeometry(geometry, { maxVertices: 7 })).rejects.toThrow("vertex limit");
  await expect(summarizeGeometry(geometry, { maxFaces: 5 })).rejects.toThrow("face limit");
  await expect(summarizeGeometry(geometry, { maxOperations: 1 })).rejects.toThrow("operation limit");
  const reason = new Error("stop geometry summary");
  await expect(summarizeGeometry(geometry, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

test("summarizes planar winding, collinear edges and empty models", async () => {
  const contour: [number, number][] = [[0, 0], [1, 0], [2, 0], [2, 3], [0, 3]];
  for (const points of [contour, [...contour].reverse()]) {
    const geometry = { dimension: 2 as const, contours: [points] };
    expect(await summarizeGeometry(geometry)).toMatchObject({ convex: true, bounding_box: { min: [0, 0], max: [2, 3], size: [2, 3] } });
    await expect(summarizeGeometry(geometry, { maxVertices: 4 })).rejects.toThrow("vertex limit");
    await expect(summarizeGeometry(geometry, { maxFaces: 0 })).rejects.toThrow("face limit");
  }
  expect(await summarizeGeometry({ dimension: 2, contours: [[[0, 0], [1, 0], [2, 0]]] })).toMatchObject({ convex: false });
  expect(await summarizeGeometry({ dimension: 3, vertices: [], faces: [] })).toEqual({ dimensions: 3, vertices: 0, facets: 0, triangular: true, convex: false });
});

test("excludes preview decorations from model bounds and counts", async () => {
  const geometry = await buildGeometry((await evaluateScad("cube(2); %translate([100,0,0])sphere(5);", { preview: true })).scene, { preview: true });
  expect(await summarizeGeometry(geometry)).toMatchObject({ vertices: 8, facets: 6, bounding_box: { min: [0, 0, 0], max: [2, 2, 2] } });
});

test("yields during inspection so callers can cancel", async () => {
  const controller = new AbortController(), reason = new Error("cancel inspection");
  const geometry = { dimension: 3 as const, vertices: Array.from({ length: 10_000 }, (): [number, number, number] => [0, 0, 0]), faces: [] };
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(summarizeGeometry(geometry, { signal: controller.signal })).rejects.toBe(reason); }
  finally { clearTimeout(timer); }
});
