import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Native OpenSCAD 2027.01.01 retains translated coordinates until a planar
// Boolean operation has at least two operands, including empty operands.
test.each([
  "union(){translate([-1e-9,0])square(1);square(0);}",
  "difference(){translate([-1e-9,0])square(1);square(0);}",
  "intersection(){translate([-1e-9,0])square(1);translate([-1,-1])square(3);}",
])("rounds the result of %s before checking a revolution's axis", async source => {
  const diagnostics: string[] = [];
  const mesh = await buildGeometry((await evaluateScad(`rotate_extrude($fn=12)${source}`)).scene,
    { onDiagnostic: d => diagnostics.push(d.message) });
  expect(diagnostics).toEqual([]);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(3, 8);
});

test.each(["union", "difference", "intersection"])("preserves a single operand's coordinates in %s", async operation => {
  const diagnostics: string[] = [];
  await buildGeometry((await evaluateScad(`rotate_extrude()${operation}()translate([-1e-9,0])square(1);`)).scene,
    { onDiagnostic: d => diagnostics.push(d.message) });
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain("may not lie across the Y axis");
});

test.each([
  { height: -3, units: -4108705 }, { height: -2, units: -2739137 },
  { height: -1, units: -1369568 }, { height: 1, units: 1369568 },
  { height: 2, units: 2739137 }, { height: 3, units: 4108705 },
])("truncates a constructed intersection for height $height", async ({ height, units }) => {
  const region = await buildGeometry((await evaluateScad(`intersection(){polygon([[-1,0],[97,${height}],[97,0]]);translate([0,-4])square([100,8]);}`)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  expect(region.contours.flat().filter(([x, y]) => x === 0 && y !== 0)).toEqual([[0, units / 134217728]]);
});

test.each([
  { width: -3, units: -4108706 }, { width: -2, units: -2739137 },
  { width: -1, units: -1369569 }, { width: 1, units: 1369569 },
  { width: 2, units: 2739137 }, { width: 3, units: 4108706 },
])("rounds horizontal-edge crossings for width $width", async ({ width, units }) => {
  const source = `intersection(){polygon([[0,-1],[${width},97],[0,97]]);translate([-4,0])square([8,100]);}`;
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  // OpenSCAD 2027.01.01 OFF export: horizontal scanline crossings round
  // to the nearest integer grid coordinate; other crossings truncate.
  expect(region.contours.flat().filter(([x, y]) => y === 0 && x !== 0)).toEqual([[units / 2 ** 27, 0]]);
});

// Native OpenSCAD 2027.01.01 removes one-grid-unit edges and nearly
// collinear corners during polygon/Boolean normalization; two units survive.
test.each([1, 2])("cleans polygon details separated by %i grid units", async units => {
  const edge = await buildGeometry((await evaluateScad(`polygon([[0,0],[${units}/2^27,0],[10,10],[0,10]]);`)).scene);
  const corner = await buildGeometry((await evaluateScad(`polygon([[0,0],[5,${units}/2^27],[10,0],[10,10],[0,10]]);`)).scene);
  if (edge?.dimension !== 2 || corner?.dimension !== 2) throw new Error("Expected planar profiles");
  expect(edge.contours[0]).toHaveLength(units === 1 ? 3 : 4);
  expect(corner.contours[0]).toHaveLength(units === 1 ? 4 : 5);
});

test("cleans grid-width regions only when a planar operation normalizes them", async () => {
  const square = "square([1/2^27,1]);";
  const direct = await buildGeometry((await evaluateScad(square)).scene);
  expect(direct).toMatchObject({ dimension: 2, contours: [expect.any(Array)] });
  for (const source of [`union(){${square}square(0);}`, `offset(delta=0)${square}`]) {
    expect(await buildGeometry((await evaluateScad(source)).scene)).toMatchObject({ dimension: 2, contours: [] });
  }
});

test.each([{ y: 1438, corners: 5 }, { y: 1439, corners: 4 }])("cleans near-straight corners at native grid distance ($y)", async ({ y, corners }) => {
  // Distances are 1.141861 and 1.141326 grid units respectively, straddling
  // the 1.1415-unit cutoff recorded from native SVG exports.
  const region = await buildGeometry((await evaluateScad(`polygon([[0,0],[1000,${y + 2}],[2000,${2 * y}],[2000,6000],[0,6000]]/2^27);`)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  expect(region.contours[0]).toHaveLength(corners);
});

test("removes a near-collinear spike that doubles back along an edge", async () => {
  // Native SVG, translated by [-5.5,-11] to expose the small coordinates,
  // retains the constructed intersection at [-1/2^27,0].
  const region = await buildGeometry((await evaluateScad("polygon([[0,0],[10,0],[10,10],[6,10],[5,12],[5.5,11+1/2^27],[0,10]]);")).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  expect(region.contours[0]).toHaveLength(6);
  expect(Math.max(...region.contours[0]!.map(p => p[1]))).toBe(11);
  expect(region.contours[0]).toContainEqual([5.5 - 1 / 2 ** 27, 11]);
});

test.each([
  { source: "minkowski(){translate([-1e-9,0])square(1);square(1);}", min: 0 },
  { source: "minkowski(){translate([3e-9,0])square(1);translate([3e-9,0])square(1);}", min: 0 },
  { source: "minkowski(){translate([4e-9,0])square(1);translate([-1e-9,0])square(1);}", min: 1 / 2 ** 27 },
  { source: "minkowski()translate([-1e-9,0])square(1);", min: -1e-9 },
  { source: "hull(){translate([-1e-9,0])square(1);translate([0,1])square(1);}", min: -1e-9 },
  { source: "fill()translate([-1e-9,0])square(1);", min: 0 },
  { source: "projection()translate([-1e-9,0,0])cube(1);", min: 0 },
  { source: "projection(cut=true)translate([-1e-9,0,-.5])cube(1);", min: 0 },
])("matches native grid conversion for $source", async ({ source, min }) => {
  const region = await buildGeometry((await evaluateScad(source)).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  expect(Math.min(...region.contours.flat().map(p => p[0]))).toBe(min);
});

test("rounds a constructed section coordinate to the nearest grid unit", async () => {
  const region = await buildGeometry((await evaluateScad("projection(cut=true)rotate([0,90,0])linear_extrude(height=1)polygon([[-1,0],[97,3],[97,0]]);")).scene);
  if (region?.dimension !== 2) throw new Error("Expected a planar profile");
  // Native SVG, shifted by -4108706/2^27, has its upper edge exactly at zero.
  expect(Math.max(...region.contours.flat().map(p => p[1]))).toBe(4108706 / 2 ** 27);
});
