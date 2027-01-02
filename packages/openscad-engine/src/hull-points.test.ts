import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";

// Native OpenSCAD hulls the referenced points without triangulating this
// deliberately nonplanar face. The unused outlier does not enter the hull.
const points = "[[0,0,0],[2,0,0],[0,3,0],[0,0,4],[2,0,4],[0,3,4],[100,100,100]]";
const polyhedron = `polyhedron(points=${points},faces=[[0,1,2,3,4,5]]);`;

test.each([
  ["", 12, [0, 0, 0], [2, 3, 4]],
  ["translate([1,2,3])", 12, [1, 2, 3], [3, 5, 7]],
  ["rotate([0,0,90])", 12, [-3, 0, 0], [0, 2, 4]],
  ["scale([2,3,4])", 288, [0, 0, 0], [4, 9, 16]],
  ["mirror([1,0,0])", 12, [-2, 0, 0], [0, 3, 4]],
  ["multmatrix([[1,0,0,1],[0,1,0,2],[0,0,1,3],[0,0,0,1]])", 12, [1, 2, 3], [3, 5, 7]],
  ["resize([4,6,8])", 96, [0, 0, 0], [4, 6, 8]],
  ["color(\"red\")", 12, [0, 0, 0], [2, 3, 4]],
  ["render()", 12, [0, 0, 0], [2, 3, 4]],
  ["union()", 12, [0, 0, 0], [2, 3, 4]]
] as const)("builds a hull from referenced polyhedron points under %s", async (wrapper, volume, min, max) => {
  const evaluation = await evaluateScad(`hull()${wrapper}${polyhedron}`);
  const geometry = await buildGeometry(evaluation.scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid hull");
  expect(meshVolume(geometry)).toBeCloseTo(volume, 9);
  const bounds = meshBounds(geometry);
  for (const axis of [0, 1, 2]) {
    expect(bounds.min[axis]).toBeCloseTo(min[axis]!, 9);
    expect(bounds.max[axis]).toBeCloseTo(max[axis]!, 9);
  }
});

test.each(["", "union()", "translate([0,0,0])"])("resolves nonplanar hull point sets under %s", async wrapper => {
  const geometry = await buildGeometry((await evaluateScad(`hull()${wrapper}{${polyhedron}translate([4,0,0])${polyhedron}}`)).scene);
  // Recorded native OFF exports: the wrappers union their two invalid
  // surfaces and produce an empty result; direct hull children retain points.
  expect(geometry?.dimension === 3 ? meshVolume(geometry) : 0).toBeCloseTo(wrapper ? 0 : 60, 9);
});

test("evaluates Boolean operands before taking their hull", async () => {
  const geometry = await buildGeometry((await evaluateScad("hull()difference(){cube(4);translate([2,2,-1])cube([3,3,6]);}")).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid hull");
  expect(meshVolume(geometry)).toBeCloseTo(56, 9);
});

test("does not hull vertices that no face references", async () => {
  const geometry = await buildGeometry((await evaluateScad(`hull()polyhedron(points=${points},faces=[]);`)).scene);
  expect(geometry?.dimension === 3 && geometry.faces.length).toBe(0);
});

test("retains face validation outside a hull", async () => {
  await expect(buildGeometry((await evaluateScad(polyhedron)).scene)).rejects.toThrow("self-intersecting or degenerate");
});
