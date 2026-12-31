import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, exportGeometry, meshBounds, meshVolume, type Mesh, type Vec3 } from "./index.js";
import native from "./pov.native.json" with { type: "json" };

function polygons(source: string): Mesh {
  const vertices: Vec3[] = [], faces: Mesh["faces"] = [];
  for (const match of source.matchAll(/polygon\s*\{\s*(\d+),([\s\S]*?)texture\s*\{/g)) {
    const points = [...match[2]!.matchAll(/<([^>]+)>/g)].map(point => point[1]!.split(",").map(Number) as Vec3);
    expect(points).toHaveLength(Number(match[1]));
    expect(points.at(-1)).toEqual(points[0]);
    faces.push({ vertices: points.slice(0, -1).map(point => { vertices.push(point); return vertices.length - 1; }) });
  }
  return { dimension: 3, vertices, faces };
}

test.each(native.cases)("exports native POV geometry and colors: $name", async fixture => {
  const geometry = await buildGeometry((await evaluateScad(fixture.source)).scene);
  if (!geometry) throw new Error("Expected geometry");
  const source = new TextDecoder().decode(await exportGeometry(geometry, { format: "pov" }));
  expect(source).toContain("#version 3.7;");
  expect(source).not.toContain("#include");
  expect(source).toContain("camera {");
  expect(source).toContain("light_source {");
  const mesh = polygons(source);
  expect(mesh.faces.length).toBeGreaterThan(0);
  expect(meshBounds(mesh)).toEqual(fixture.bounds);
  expect(meshVolume(mesh)).toBeCloseTo(fixture.volume, 10);
  const colors = [...new Set([...source.matchAll(/rgbf\s*<([^>]+)>/g)].map(match => match[1]!.split(",").map(Number).join(",")))].sort().map(color => color.split(",").map(Number));
  expect(colors).toHaveLength(fixture.colors.length);
  for (const [i, color] of colors.entries()) for (const [j, component] of color.entries()) expect(component).toBeCloseTo(fixture.colors[i]![j]!, 5);
});

test("supports the shared camera for a self-contained orthographic POV scene", async () => {
  const geometry = await buildGeometry((await evaluateScad("cube([2,3,4]);")).scene);
  if (!geometry) throw new Error("Expected geometry");
  const source = new TextDecoder().decode(await exportGeometry(geometry, { format: "pov", camera: { eye: [0,0,10], target: [0,0,0], up: [0,1,0], height: 12, projection: "orthographic" } }));
  expect(source).toContain("orthographic");
  expect(source).toContain("location <0,0,10>");
  expect(source).toContain("up <0,1,0> * (12)");
  expect(source).toContain("right <1,0,0> * (12) * image_width/image_height");
});

test("retains perspective field of view and rolled camera basis", async () => {
  const geometry: Mesh = { dimension: 3, vertices: [[0,0,0], [2,0,0], [0,2,0]], faces: [{ vertices: [0,1,2] }] };
  const source = new TextDecoder().decode(await exportGeometry(geometry, { format: "pov", camera: { eye: [0,0,10], target: [0,0,0], up: [1,0,0], projection: "perspective", fieldOfView: 90 } }));
  expect(source).toContain("perspective");
  const direction = source.match(/direction <([^>]+)>/)![1]!.split(",").map(Number);
  expect(direction[0]).toBe(0); expect(direction[1]).toBe(0); expect(direction[2]).toBeCloseTo(-0.5, 12);
  expect(source).toContain("up <1,0,0>");
  expect(source).toContain("right <0,-1,0> * image_width/image_height");
});

test("fits the default orthographic camera at portrait and landscape aspect ratios", async () => {
  const geometry = await buildGeometry((await evaluateScad("cube([2,3,6]);")).scene);
  if (!geometry) throw new Error("Expected geometry");
  const source = new TextDecoder().decode(await exportGeometry(geometry, { format: "pov" }));
  expect(source).toContain("* (7.875 * max(1,image_height/image_width))");
});

test("rejects non-finite colors and invalid cameras", async () => {
  const geometry: Mesh = { dimension: 3, vertices: [[0,0,0], [2,0,0], [0,2,0]], faces: [{ vertices: [0,1,2], color: [1,0,0,NaN] }] };
  await expect(exportGeometry(geometry, { format: "pov" })).rejects.toThrow("non-finite POV");
  await expect(exportGeometry(geometry, { format: "pov", camera: { eye: [0,0,1], target: [0,0,0], up: [0,0,1] } })).rejects.toThrow("camera direction");
});

test("rejects planar POV models and bounds output and work", async () => {
  await expect(exportGeometry({ dimension: 2, contours: [] }, { format: "pov" })).rejects.toThrow("3D geometry");
  const geometry = await buildGeometry((await evaluateScad("cube();")).scene);
  if (!geometry) throw new Error("Expected geometry");
  await expect(exportGeometry(geometry, { format: "pov", maxOutputBytes: 50 })).rejects.toThrow("output byte limit");
  await expect(exportGeometry(geometry, { format: "pov", maxOperations: 1 })).rejects.toThrow("operation limit");
  const reason = new Error("cancel POV export");
  await expect(exportGeometry(geometry, { format: "pov", signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});
