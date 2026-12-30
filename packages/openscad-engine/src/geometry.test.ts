import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry, type Mesh } from "./geometry.js";
import { meshVolume, meshBounds } from "./mesh.js";

async function mesh(source: string): Promise<Mesh> {
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  return result;
}

test("tessellates primitives with outward faces and exact dimensions", async () => {
  const cube = await mesh("cube([2,3,4],center=true);");
  expect(meshBounds(cube)).toEqual({min:[-1,-1.5,-2],max:[1,1.5,2]});
  expect(meshVolume(cube)).toBeCloseTo(24,10);
  const cylinder = await mesh("cylinder(r=2,h=3,$fn=4);");
  expect(meshVolume(cylinder)).toBeCloseTo(24,10);
  const sphere = await mesh("sphere(r=2,$fn=12);");
  expect(meshVolume(sphere)).toBeGreaterThan(25);
  expect(meshVolume(sphere)).toBeLessThan(4/3*Math.PI*8);
});

test("applies transforms and preserves outward orientation under reflection", async () => {
  const result = await mesh("translate([5,0,0]) mirror([1,0,0]) scale([2,3,4]) cube(1);");
  expect(meshBounds(result)).toEqual({min:[3,0,0],max:[5,3,4]});
  expect(meshVolume(result)).toBeCloseTo(24,10);
  const rotated = await mesh("rotate([0,0,90]) cube([2,3,4]);");
  expect(meshBounds(rotated)).toEqual({min:[-3,0,0],max:[0,2,4]});
});

test("computes actual union, subtraction and intersection surfaces", async () => {
  const shapes = "{cube([2,2,2]); translate([1,0,0]) cube([2,2,2]);}";
  expect(meshVolume(await mesh("union()"+shapes))).toBeCloseTo(12,9);
  expect(meshVolume(await mesh("difference()"+shapes))).toBeCloseTo(4,9);
  expect(meshVolume(await mesh("intersection()"+shapes))).toBeCloseTo(4,9);
});

test("subtracts enclosed solids and handles identical and disjoint operands", async () => {
  expect(meshVolume(await mesh("difference(){cube(4,center=true);cube(2,center=true);} "))).toBeCloseTo(56,9);
  expect(meshVolume(await mesh("union(){cube(2);cube(2);} "))).toBeCloseTo(8,9);
  expect(meshVolume(await mesh("difference(){cube(2);cube(2);} "))).toBeCloseTo(0,9);
  expect(meshVolume(await mesh("intersection(){cube(2);translate([3,0,0])cube(2);} "))).toBeCloseTo(0,9);
});

test("bounds tessellation before allocating geometry and preserves cancellation", async () => {
  const scene = (await evaluateScad("sphere($fn=100000);")).scene;
  await expect(buildGeometry(scene,{maxVertices:100})).rejects.toThrow("vertex limit");
  const reason=new Error("cancel geometry");
  await expect(buildGeometry(scene,{signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});

test("extrudes 2D unions and holes into closed solids", async () => {
  const ring=await mesh("linear_extrude(3) difference(){square(4,center=true);square(2,center=true);}");
  expect(meshVolume(ring)).toBeCloseTo(36,9);
  const joined=await mesh("linear_extrude(2) union(){square(2);translate([1,0])square(2);}");
  expect(meshVolume(joined)).toBeCloseTo(12,9);
});

test("triangulates concave polygons and explicit holes regardless of path winding", async () => {
  const concave=await mesh("linear_extrude(2) polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);");
  expect(meshVolume(concave)).toBeCloseTo(10,9);
  const hole=await mesh("linear_extrude(2) polygon(points=[[0,0],[4,0],[4,4],[0,4],[1,1],[3,1],[3,3],[1,3]],paths=[[0,1,2,3],[4,5,6,7]]);");
  expect(meshVolume(hole)).toBeCloseTo(24,9);
});

test("preserves polygon area through 2D affine transformations", async () => {
  const result=await mesh("linear_extrude(2,center=true) translate([3,4]) rotate(90) mirror([1,0]) square([2,3]);");
  expect(meshVolume(result)).toBeCloseTo(12,9);
  expect(meshBounds(result)).toEqual({min:[0,2,-1],max:[3,4,1]});
});

function expectClosed(result: Mesh): void {
  const edges = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
}

test("closes extrusion caps at concavities, holes and touching boundaries", async () => {
  for (const source of [
    "difference(){square(4);translate([1,0])square([2,2]);}",
    "polygon([[0,0],[3,3],[0,3],[3,0]]);",
    "difference(){circle(5,$fn=16);translate([1,1])circle(2,$fn=9);}",
    "union(){square(2);translate([2,2])square(2);}"
  ]) expectClosed(await mesh(`linear_extrude(2) ${source}`));
});

test("matches native rotation then anisotropic scaling of twisted extrusions", async () => {
  // Recorded from OpenSCAD 2026.11-RC1 OFF output (six significant digits).
  const result = await mesh("linear_extrude(4,twist=90,slices=3,scale=[2,0.5]) translate([3,0])square(2);");
  expectClosed(result);
  const bounds = meshBounds(result);
  expect(bounds.min[1]).toBeCloseTo(-2.88675, 5);
  expect(bounds.max[0]).toBeCloseTo(7.10684, 5);
  expect(meshVolume(result)).toBeCloseTo(16.688017529, 4);
});

test("revolves profiles with closed axis vertices and partial-angle caps", async () => {
  const full = await mesh("rotate_extrude($fn=12) translate([2,0])square([1,3]);");
  expectClosed(full);
  expect(meshVolume(full)).toBeCloseTo(45, 8);
  const partial = await mesh("rotate_extrude(angle=90,$fn=12) square([2,3]);");
  expectClosed(partial);
  expect(meshVolume(partial)).toBeCloseTo(9, 8);
  expect(meshBounds(partial)).toEqual({min:[0,0,0],max:[2,2,3]});
});

test("triangulates polyhedron faces using native inward input winding", async () => {
  const result = await mesh("polyhedron(points=[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[1,1,3]],faces=[[0,1,2,3],[4,1,0],[4,2,1],[4,3,2],[4,0,3]]);");
  expectClosed(result);
  expect(meshVolume(result)).toBeCloseTo(4, 9);
});

test("builds convex hulls in both dimensions", async () => {
  const solid = await mesh("hull(){cube(1);translate([2,2,2])cube(1);}");
  expectClosed(solid);
  expect(meshVolume(solid)).toBeCloseTo(7, 9);
  const flat = await mesh("linear_extrude(2) hull(){square(1);translate([2,2])square(1);}");
  expectClosed(flat);
  expect(meshVolume(flat)).toBeCloseTo(10, 9);
});

test("welds collapsed cone tips and extrusion tops", async () => {
  expectClosed(await mesh("cylinder(r1=2,r2=0,h=4,$fn=9);"));
  expectClosed(await mesh("linear_extrude(4,scale=0) square(2);"));
});

test("joins disjoint high-resolution meshes without quadratic BSP work", async () => {
  const scene = (await evaluateScad("union(){sphere($fn=32);translate([4,0,0])sphere($fn=32);}")).scene;
  const result = await buildGeometry(scene, {maxOperations:10000});
  expect(result?.dimension).toBe(3);
});

test("resizes selected axes with optional proportional scaling", async () => {
  const fixed = await mesh("resize([8,0,0]) cube([2,3,4]);");
  expect(meshBounds(fixed)).toEqual({min:[0,0,0],max:[8,3,4]});
  const proportional = await mesh("resize([8,0,0],auto=true) cube([2,3,4]);");
  expect(meshBounds(proportional)).toEqual({min:[0,0,0],max:[8,12,16]});
});

test("projects silhouettes and planar cross sections including holes", async () => {
  const shape = "difference(){cube(4,center=true);cylinder(r=1,h=8,center=true,$fn=4);}";
  const cut = await mesh(`linear_extrude(2) projection(cut=true) ${shape}`);
  expect(meshVolume(cut)).toBeCloseTo(28,8);
  expectClosed(cut);
  const shadow = await mesh("linear_extrude(2) projection() rotate([45,0,0])cube(2,center=true);");
  expect(meshVolume(shadow)).toBeCloseTo(8*Math.SQRT2,8);
});

test("offsets polygon boundaries and removes eroded-away regions", async () => {
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=1) square(2);"))).toBeCloseTo(32,8);
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=-0.5) square(2);"))).toBeCloseTo(2,8);
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=-2) square(2);"))).toBeCloseTo(0,8);
  const rounded = await mesh("linear_extrude(2) offset(r=1,$fn=8) square(2);");
  expect(meshVolume(rounded)).toBeCloseTo(24+4*Math.SQRT2,8);
});

test("computes Minkowski sums for convex solids and concave regions", async () => {
  const solid = await mesh("minkowski(){cube(2);cube(1);}");
  expectClosed(solid);
  expect(meshVolume(solid)).toBeCloseTo(27,8);
  const flat = await mesh("linear_extrude(2) minkowski(){polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);square(1);}");
  expect(meshVolume(flat)).toBeCloseTo(24,8);
});

test("decomposes concave solids for Minkowski sums", async () => {
  const result = await mesh("minkowski(){linear_extrude(1)polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);cube(1);}");
  expect(meshVolume(result)).toBeCloseTo(24,8);
});

test("uses native square joins for chamfered offsets", async () => {
  // Native square joins cut the miter at one offset radius from the corner.
  const result = await mesh("linear_extrude(2) offset(delta=1,chamfer=true) square(2);");
  expect(meshVolume(result)).toBeCloseTo(30.6274169979695,8);
});

test("repairs Boolean intersection edges into a closed indexed surface", async () => {
  expectClosed(await mesh("difference(){cube([4,4,2],center=true);cylinder(r=1,h=4,center=true,$fn=9);}"));
  expectClosed(await mesh("union(){cube(2);translate([1,0.5,0.5])cube(2);}"));
});

test("clips finely tessellated convex primitives without quadratic BSP construction", async () => {
  const scene = (await evaluateScad("intersection(){sphere($fn=96);cube(0.1,center=true);}")).scene;
  const result = await buildGeometry(scene,{maxOperations:1000000});
  if(result?.dimension!==3)throw new Error("Expected solid");
  expect(meshVolume(result)).toBeCloseTo(0.001,10);
});

test("treats rotation around a zero axis as the identity", async () => {
  const result=await mesh("rotate(90,[0,0,0])cube([2,3,4]);");
  expect(meshVolume(result)).toBeCloseTo(24,10);
  expect(meshBounds(result)).toEqual({min:[0,0,0],max:[2,3,4]});
});

test("derives extrusion slices from angular resolution and tapered helix length", async () => {
  // Z-level counts recorded from native OpenSCAD 2026.11-RC1 exports.
  const coarse = await mesh("linear_extrude(20,twist=90,$fn=8)square([20,10],center=true);");
  expect(new Set(coarse.vertices.map(p=>p[2])).size).toBe(3);
  const tapered = await mesh("linear_extrude(40,twist=-360,scale=0,$fs=1,$fa=1)square([20,10],center=true);");
  expect(new Set(tapered.vertices.map(p=>p[2])).size).toBe(57);
});
