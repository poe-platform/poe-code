import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry, type Mesh } from "./geometry.js";
import { cross, dot, meshVolume, meshBounds, type Vec2, type Vec3 } from "./mesh.js";
import { booleanRegion, regionArea } from "./regions.js";
import { GeometryBudget } from "./geometry-budget.js";
import type { Diagnostic } from "./ast.js";

async function mesh(source: string): Promise<Mesh> {
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  return result;
}

test.each([
  [1.0000000029802323, 1],
  [1.0000000037252903, 1.0000000074505806],
  [1.0000000044703483, 1.0000000074505806],
  [-0.9999999970197677, -1],
  [-0.9999999962747097, -1],
  [-0.9999999955296517, -0.9999999925494194],
  [-1.0000000037252903, -1.0000000074505806]
])("rounds polygon coordinates before transforms: %s", async (input, rounded) => {
  // Recorded OpenSCAD 2026.11-RC1 coordinates, including half-grid ties.
  const result = await mesh(`linear_extrude(1)translate([.125,0])polygon([[${input},0],[3,0],[3,1],[${input},1]]);`);
  expect(meshBounds(result).min[0]).toBe(rounded + .125);
  expectClosed(result);
});

test("preserves the separate sides of adjacent rounded polygon extrusions", async () => {
  const result = await mesh(`for(t=[[79.375,59.266666666666666,0],[84.66666666666667,63.5,0]])
    translate(t)linear_extrude(.79375)polygon([[0,0],[0,8.466666666666667],
      [5.291666666666667,8.466666666666667],[5.291666666666667,4.233362376299336]]);`);
  // Native output has two closed shells: rounding the profile leaves a gap.
  // Check their surfaces, since volume alone cannot detect a welded seam.
  const neighbors = new Map<number, Set<number>>();
  for (const face of result.faces) for (const vertex of face.vertices) {
    const linked = neighbors.get(vertex) ?? new Set<number>();
    for (const other of face.vertices) linked.add(other);
    neighbors.set(vertex, linked);
  }
  let components = 0;
  while (neighbors.size) {
    components++;
    const pending = [neighbors.keys().next().value!];
    while (pending.length) {
      const vertex = pending.pop()!;
      for (const other of neighbors.get(vertex) ?? []) if (other !== vertex) pending.push(other);
      neighbors.delete(vertex);
    }
  }
  expect(components).toBe(2);
  expect(meshVolume(result)).toBeCloseTo(53.3431853, 6);
  expectClosed(result);
});

test("closes a rounded extruded profile where it extends past its supporting wall", async () => {
  const result = await mesh(`$fn=32;translate([-44.97704999999999,-38.099999999999994,0]){
    translate([0,0,18.25625])translate([84.66666666666667,63.5,0])
      linear_extrude(.79375)polygon([[0,0],[0,8.466666666666667],
        [5.291666666666667,8.466666666666667],[5.291666666666667,4.233362376299336]]);
    translate([84.66666666666667,71.96666666666667,0])
      translate([-.26458333333333334,-.5291666666666667,0])cube([5.55625,.5291666666666667,19.05]);
  }`);
  expectClosed(result);
});

test("bounds spatial partitioning of a repeated twisted extrusion", async () => {
  const source = `rotate([-45,0,0])rotate([0,-atan(1/sqrt(2)),0])difference(){
    rotate([45,atan(1/sqrt(2)),0])cube(35,center=true);
    linear_extrude(height=35*sqrt(3),twist=240,center=true,slices=100){
      for(a=[0,120,240])rotate(a+60)translate([-.2,0])square([.4,3500]);
      for(a=[0,120])rotate(a)polygon([[0,0],[0,-3500],3500*[sin(60),cos(60)]]);
    }
  }`;
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 1_450_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(13603.842983642176, 5);
  expectClosed(result);
});

test("closes nearly parallel intersections between a rounded profile and a rotated beam", async () => {
  const result = await mesh(`$fn=100;
    translate([0,0,-.01])linear_extrude(10.02)polygon([[0,0],[45.8257569495584,20],[45.8257569495584,-20]]);
    rotate(-23.57817847820185)translate([0,-3,0])cube([50,3,10]);
  `);
  expectClosed(result);
});

test("closes a subdivided seam where a sloped support meets an extruded plate", async () => {
  const result = await mesh(`
    translate([29,91.5,4.5])hull(){cube([10,20,.001]);translate([30,0,30])cube([10,20,.001]);}
    translate([0,91.5,4.5])cube([10,20,.001]);
    translate([30,0,34.5])linear_extrude(4.5)hull(){
      translate([35,126.5])circle(5,$fn=3);translate([5,5])circle(5,$fn=3);
    }
  `);
  // Recorded OpenSCAD 2026.11-RC1 Manifold OFF output (six-digit coordinates).
  expect(meshVolume(result)).toBeCloseTo(10832.225, 0);
  expectClosed(result);
});

test.each([
  ["difference", "[50,10,10]", "[x,0,0]", 4835.120343],
  ["intersection", "[50,10,10]", "[x,0,0]", 164.879657],
  ["union", "[50,10,10]", "[x,0,0]", 5000],
  ["difference", "[10,50,10]", "[0,-x,0]", 4835.120343]
] as const)("combines separated curved solids without rebuilding their convex partitions: %s %s %s", async (operation, size, position, volume) => {
  const source = `$fn=32;${operation}(){cube(${size},center=true);for(x=[-16:8:16])translate(${position})sphere(2);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 1_000_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 3);
  expectClosed(result);
});

test("clips a curved solid and a hollow box within bounded work", async () => {
  const source = "$fn=32;translate([0,0,8])difference(){cube(16,center=true);sphere(10.5);}translate([0,0,8.5])sphere(8.5);";
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: 1_000_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Native OpenSCAD's separately tessellated box and enclosed sphere.
  expect(meshVolume(result)).toBeCloseTo(2940.188893, 3);
  expectClosed(result);
});

test("warns about missing polygon points and preserves the surrounding model", async () => {
  const diagnostics: Diagnostic[] = [];
  const evaluated = await evaluateScad("linear_extrude(2){\npolygon();\nsquare(3);\n}", { filename: "/label.scad" });
  const result = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBe(18);
  expect(diagnostics).toMatchObject([{ severity: "warning", message: expect.stringContaining("polygon points"), location: { file: "/label.scad", line: 2 } }]);
  const empty = await buildGeometry((await evaluateScad("intersection(){polygon();square(3);}")).scene);
  expect(empty).toEqual({ dimension: 2, contours: [] });
  const reason = new Error("reject geometry warning");
  await expect(buildGeometry(evaluated.scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
});

test.each([
  ["", 1, 1],
  ["points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]]", 1, 1],
  ["points=[false,[2,0,0],[0,2,0],[0,0,3]],faces=[[0,1,2],[0,3,1],[1,3,2],[2,3,0]]", 3, 1],
  ["points=[[0,0],[2,0],[0,2],[0,0,3]],faces=[[0,1,2],[0,3,1],[1,3,2],[2,3,0]]", 3, 0],
  ["points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],faces=[[0,1,2,4],[0,3,1],[1,3,2],[2,3,0]]", 3, 1],
  ["points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],faces=[[0,1.2,2.8],[0,3,1],[1,3,2],[2,3,0]]", 3, 0],
  ["points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],faces=[true,[0,1,2],[0,3,1],[1,3,2],[2,3,0]]", 3, 1],
  ["points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],faces=true", 1, 1]
] as const)("recovers polyhedron parameters using native defaults: %s", async (parameters, volume, warnings) => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`polyhedron(${parameters});translate([4,0,0])cube(1);`, { filename: "/solid.scad" })).scene;
  const result = await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 6);
  expectClosed(result);
  expect(diagnostics).toHaveLength(warnings);
  for (const diagnostic of diagnostics) expect(diagnostic).toMatchObject({ severity: "warning", location: { file: "/solid.scad", line: 1 } });
});

test.each(["union", "difference", "intersection", "hull"])("recovers mixed dimensions in %s using the first child", async operation => {
  for (const [children, dimension] of [["cube(2);\nsquare(3);", 3], ["square(3);\ncube(2);", 2]] as const) {
    const diagnostics: Diagnostic[] = [];
    const scene = (await evaluateScad(`${operation}(){\n${children}\n}`, { filename: "/mixed.scad" })).scene;
    const result = await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    expect(result?.dimension).toBe(dimension);
    if (result?.dimension === 3) expect(meshVolume(result)).toBeCloseTo(operation === "intersection" ? 0 : 8, 8);
    else if (result?.dimension === 2) expect(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBe(operation === "intersection" ? 0 : 9);
    expect(diagnostics).toMatchObject([
      { severity: "warning", message: expect.stringContaining("Mixing 2D and 3D") },
      { severity: "warning", message: `Ignoring ${dimension === 3 ? 2 : 3}D child object for ${dimension}D operation`, location: { file: "/mixed.scad", line: 3 } }
    ]);
    const reason = new Error("reject mixed dimensions");
    await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
  }
});

test.each(["union", "difference", "intersection", "hull"])("keeps empty first-child dimensions in %s", async operation => {
  const solid = await buildGeometry((await evaluateScad(`${operation}(){cube(0);square(3);}`)).scene);
  expect(solid).toMatchObject({ dimension: 3, vertices: [], faces: [] });
  const planar = await buildGeometry((await evaluateScad(`${operation}(){square(0);cube(3);}`)).scene);
  expect(planar).toMatchObject({ dimension: 2, contours: [] });
  const disabled = await buildGeometry((await evaluateScad(`${operation}(){*square(3);cube(2);}`)).scene);
  expect(disabled?.dimension).toBe(3);
  if (disabled?.dimension === 3) expect(meshVolume(disabled)).toBeCloseTo(8, 8);
});

test("filters mixed Minkowski children before combining compatible operands", async () => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad("minkowski(){cube(2);square(3);cube(4);}")).scene;
  const solid = await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (solid?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(solid)).toBeCloseTo(216, 8);
  expect(diagnostics).toHaveLength(2);
  const flat = await buildGeometry((await evaluateScad("minkowski(){square(3);cube(2);square(4);}")).scene);
  if (flat?.dimension !== 2) throw new Error("Expected a region");
  expect(flat.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBe(49);
  expect(await buildGeometry((await evaluateScad("minkowski(){square(3);cube(2);}")).scene)).toEqual({ dimension: 2, contours: [] });
});

test("bounds malformed polyhedron faces and preserves diagnostic cancellation", async () => {
  const scene = (await evaluateScad("polyhedron([[0,0,0],[2,0,0],[0,2,0]],faces=[true,[0,1,2,99]]);")).scene;
  const reason = new Error("stop on invalid face");
  await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
  await expect(buildGeometry(scene, { maxVertices: 4 })).rejects.toThrow("vertex limit");
  const diagnostics: Diagnostic[] = [];
  await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  expect(diagnostics[1]?.message).toContain("faces[1][3]");
  const empty = (await evaluateScad("intersection(){polyhedron();cube(3);}")).scene;
  expect(await buildGeometry(empty)).toEqual({ dimension: 3, vertices: [], faces: [] });
});

test.each([
  ["[[0,1,2,3,4]]", 5, 1], ["[[4,0,1,2,3]]", 5, 1],
  ["[[0,1,-1,2,3]]", 5, 1], ["[[0,1.1,2.9,3]]", 5, 0],
  ["[[0,-0.5,1,2,3]]", 5, 0], ['[[1,2,"bad",3]]', 3, 1],
  ["[[1,2,0/0,3]]", 3, 1], ["[[0,1,2,3],[9,10,11]]", 5, 3],
  ["[]", 5, 0], ["[[]]", 1, 0], ["[[99]]", 1, 1],
  ["[0,1,2,3]", 5, 4], ["true", 5, 1], ["undef", 5, 0],
  ["[true,[0,1,2]]", 3, 1], ["[[0,1,2],true]", 3, 1]
] as const)("preserves polygon geometry with paths=%s", async (paths, volume, warnings) => {
  const diagnostics: Diagnostic[] = [];
  const evaluated = await evaluateScad(`linear_extrude(1){\npolygon([[0,0],[2,0],[2,2],[0,2]],paths=${paths});translate([4,0])square(1);}`, { filename: "/paths.scad" });
  const result = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Recorded native OpenSCAD areas extruded by one unit.
  expect(meshVolume(result)).toBeCloseTo(volume, 6);
  expectClosed(result);
  expect(diagnostics).toHaveLength(warnings);
  for (const diagnostic of diagnostics) expect(diagnostic).toMatchObject({ severity: "warning", location: { file: "/paths.scad", line: 2 } });
});

test("bounds invalid polygon paths and preserves diagnostic cancellation", async () => {
  const scene = (await evaluateScad("polygon([[0,0],[2,0],[2,2]],[[0,1,2,3]]);")).scene;
  const reason = new Error("stop on invalid index");
  await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
  await expect(buildGeometry(scene, { maxVertices: 4 })).rejects.toThrow("vertex limit");
  const diagnostics: Diagnostic[] = [];
  await buildGeometry((await evaluateScad("polygon([[0,0],[2,0],[2,2]],[true,[0,1,2,3]]);")).scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  expect(diagnostics[1]?.message).toContain("paths[1][3]");
});

test.each([
  ["[[0,0],[2,0],[2,2,9],[0,2]]", 1, 1],
  ["[[0,0],[2,0],[2],[0,2]]", 1, 1],
  ["[[0,0],[2,0],[2,0/0],[0,2]]", 1, 1],
  ["[[0,0],[2,0],true,[0,2]]", 1, 1],
  ["[true,[2,0],[2,2],[0,2]]", 5, 1],
  ["[0,1,2]", 1, 3]
] as const)("uses the native origin fallback for polygon points=%s", async (points, volume, warnings) => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`linear_extrude(1){polygon(points=${points});translate([4,0])square(1);}`)).scene;
  const result = await buildGeometry(scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 6);
  expect(diagnostics).toHaveLength(warnings);
  for (const diagnostic of diagnostics) expect(diagnostic.message).toContain("to a vec2 of numbers");
});

test.each([
  ["$fa=0/0", 1], ["$fs=0/0", 13.4747015641], ["$fn=0/0", 6.1961523294],
  ["$fa=1/0", 10.5105653673], ["$fs=1/0", 10.5105653673], ["$fn=1/0", 6.1961523294],
  ['$fa="bad"', 11.9456406366], ['$fs="bad"', 13.4747015641], ["$fn=-1/0", 11.9456406366]
] as const)("matches non-finite fragment controls for %s", async (setting, volume) => {
  const result = await mesh(`linear_extrude(1){circle(r=2,${setting});translate([4,0])square(1);}`);
  expect(meshVolume(result)).toBeCloseTo(volume, 4);
  expectClosed(result);
});

test.each(['"bad"', "true", "undef"])("uses zero for nonnumeric angle controls: %s", async value => {
  const result = await mesh(`linear_extrude(1){circle(r=100,$fa=${value});translate([210,0])square(1);}`);
  expect(meshVolume(result)).toBeCloseTo(31414.84346583164, 3);
});

test("does not let invalid fragment counts disable resource limits", async () => {
  const scene = (await evaluateScad("linear_extrude(1){let($fa=0/0)circle(1);square(1);}")).scene;
  await expect(buildGeometry(scene, { maxVertices: 1 })).rejects.toThrow("vertex limit");
  expect(() => new GeometryBudget({}).allocate(NaN, 0)).toThrow("vertex limit");
  expect(() => new GeometryBudget({}).allocate(0, NaN)).toThrow("face limit");
  expect(() => new GeometryBudget({}).step(NaN)).toThrow("operation limit");
});

test("preserves implicit unions at module and control-flow boundaries", async () => {
  const pair = "{cube(2);translate([3,0,0])cube(2);}";
  for (const child of ["pair();", "for(x=[0,3])translate([x,0,0])cube(2);", "if(true)" + pair,
    "let(x=1)" + pair, "assign(x=1)" + pair, "echo(1)" + pair, "assert(true)" + pair,
    "forward()" + pair, "group()" + pair]) {
    const result = await mesh("module pair()" + pair + "module forward(){children();}difference(){" + child + "cube();}");
    expect(meshVolume(result), child).toBeCloseTo(15, 10);
    expect(meshBounds(result)).toEqual({ min: [0, 0, 0], max: [5, 2, 2] });
    expectClosed(result);
  }
  // A bare block supplies separate Boolean operands, unlike a module call.
  expect(meshVolume(await mesh("difference(){" + pair + "cube();}"))).toBeCloseTo(7, 10);
});

test("distinguishes empty Boolean operands from absent or disabled children", async () => {
  // Recorded with OpenSCAD 2021.01 and 2026.12: empty groups absorb
  // intersections and cannot become the minuend's following sibling.
  const empty = ["union();", "group();", "for(i=[])cube();", "let(x=1){}", "empty();",
    "translate([1,0,0]){}", "if(true){}", "if(true)unknown();",
    "if(false)cube();else {}", "for(i=[1])if(false)cube();",
    "pass()%cube();", "if(true)%cube();", "echo(1)%cube();", "assert(true)%cube();"];
  const absent = ["if(false)cube();", "unknown();", "*cube();", "%cube();",
    "children();", "echo(1);", "assert(true);", "{}"];
  const prefix = "module empty(){} module pass(){children();}";
  for (const primitive of ["cube(2);", "square(2);"]) {
    for (const operand of [...empty, ...absent]) {
      const vanishes = empty.includes(operand);
      for (const source of [`intersection(){${operand}${primitive}}`,
        `intersection(){${primitive}${operand}}`, `difference(){${operand}${primitive}}`]) {
        const result = await buildGeometry((await evaluateScad(prefix + source)).scene);
        expect(result === undefined, source).toBe(vanishes);
        if (result?.dimension === 3) expect(meshVolume(result)).toBeCloseTo(8, 10);
        if (result?.dimension === 2) expect(result.contours.reduce((a, c) => a + regionArea(c), 0)).toBeCloseTo(4, 10);
      }
      const result = await buildGeometry((await evaluateScad(prefix + `difference(){${primitive}${operand}}`)).scene);
      expect(result, operand).toBeDefined();
    }
  }
});

test("unions arrays of separate solids without repeatedly copying the growing mesh", async () => {
  const scene = (await evaluateScad("for(i=[0:127])translate([i*2,0,0])cube();")).scene;
  const result = await buildGeometry(scene, { maxVertices: 15_000, maxFaces: 15_000 });
  if (result?.dimension !== 3) throw new Error("Expected solid array");
  expect(meshVolume(result)).toBeCloseTo(128, 10);
  expect(meshBounds(result)).toEqual({ min: [0,0,0], max: [255,1,1] });
  expectClosed(result);
});

test("fills planar holes while preserving separate and mirrored outer boundaries", async () => {
  const source = "{difference(){square(10);translate([2,2])square(6);}translate([4,4])square(2);translate([12,0])square(2);}";
  for (const transform of ["", "mirror([1,0,0])"]) {
    const result = await buildGeometry((await evaluateScad("fill()" + transform + source)).scene);
    if (result?.dimension !== 2) throw new Error("Expected a filled region");
    // OpenSCAD 2026.11 RC1: two outer contours, area 100 + 4.
    expect(result.contours).toHaveLength(2);
    expect(result.contours.reduce((a, c) => a + regionArea(c), 0)).toBeCloseTo(104, 10);
    const solid = await mesh("linear_extrude(3)fill()" + transform + source);
    expect(meshVolume(solid)).toBeCloseTo(312, 10);
    expectClosed(solid);
  }
  expect(await buildGeometry((await evaluateScad("fill();")).scene)).toBeUndefined();
  expect(meshVolume(await mesh("fill()cube(2);"))).toBeCloseTo(8, 10);
});

test("unions arrays of separate planar regions within the same bounded work budget", async () => {
  const scene = (await evaluateScad("for(i=[0:127])translate([i*2,0])square();")).scene;
  const result = await buildGeometry(scene, { maxOperations: 100_000 });
  if (result?.dimension !== 2) throw new Error("Expected planar array");
  expect(result.contours.length).toBe(128);
  expect(result.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo(128, 10);
});

test("assembles clipped Boolean surfaces without repartitioning the final boundary", async () => {
  const scene = (await evaluateScad("union(){sphere(3,$fn=24);translate([2,0,0])sphere(3,$fn=24);}")).scene;
  const result = await buildGeometry(scene, { maxOperations: 900_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(163.39435, 3);
  expect(meshBounds(result).min[0]).toBeCloseTo(-3 * Math.cos(Math.PI / 24), 10);
  expectClosed(result);
});

test("avoids partitioning Boolean faces outside the other solid's bounds", async () => {
  const source = "{sphere(5,$fn=24);translate([8,0,0])sphere(5,$fn=24);}";
  const results: Mesh[] = [];
  for (const operation of ["union", "difference", "intersection"]) {
    const result = await buildGeometry((await evaluateScad(operation + "()" + source)).scene, {maxOperations:300_000});
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    expectClosed(result);
    results.push(result);
  }
  const original = meshVolume(await mesh("sphere(5,$fn=24);"));
  expect(meshVolume(results[0]!) + meshVolume(results[2]!)).toBeCloseTo(2 * original, 8);
  expect(meshVolume(results[1]!) + meshVolume(results[2]!)).toBeCloseTo(original, 8);
});

test("closes bracing faces whose coincident vertices straddle a spatial bucket", async () => {
  const result = await mesh("union(){cube([22,16,2]);cube([2,16,32]);translate([1.9999,2,1.9999])rotate([90,0,0])linear_extrude(2)polygon([[0,0],[20,0],[0,30]]);}");
  expectClosed(result);
  expect(meshVolume(result)).toBeCloseTo(2263.9900000416665, 7);
});

test("partitions concave revolved boundaries within a bounded work budget", async () => {
  const scene = (await evaluateScad("union(){rotate_extrude($fn=24)translate([5,0])circle(1,$fn=24);translate([0,0,-1])cylinder(r=5,h=1,$fn=24);}")).scene;
  const result = await buildGeometry(scene, { maxOperations: 600_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(152.02729, 4);
  expectClosed(result);
});

test("balances a curved boundary without changing solid classification", async () => {
  const torus = "rotate_extrude($fn=48)translate([5,0])circle(1,$fn=48);";
  const scene = (await evaluateScad("intersection(){" + torus + "translate([0,-10,-2])cube([10,20,4]);}")).scene;
  const result = await buildGeometry(scene, { maxOperations: 1_500_000 });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Half a polygonal torus: half the cross-section area times the
  // polygonal path length at its centroid radius.
  expect(meshVolume(result)).toBeCloseTo(48 * 48 / 4 * 5 * Math.sin(Math.PI / 24) ** 2, 8);
  expectClosed(result);
});

test("clips a finely tessellated annulus within a bounded partition budget", async () => {
  const scene = (await evaluateScad("difference(){difference(){cylinder(r=5,h=2,$fn=128);cylinder(r=3,h=2,$fn=128);}translate([0,-6,-1])cube([6,12,4]);}")).scene;
  const result = await buildGeometry(scene, { maxOperations: 330_000 });
  if (result?.dimension !== 3) throw new Error("Expected half an annulus");
  expect(meshVolume(result)).toBeCloseTo(16 * 64 * Math.sin(Math.PI / 64), 9);
  expectClosed(result);
});

test.each([
  { slices: "0", levels: 2 }, { slices: "-1", levels: 2 },
  { slices: "1.5", levels: 2 }, { slices: "2.9", levels: 3 },
  { slices: '"foo"', levels: 3 }, { slices: "undef", levels: 3 }, { slices: "true", levels: 3 }
])("normalizes extrusion slices=$slices like OpenSCAD", async ({ slices, levels }) => {
  const result = await mesh(`linear_extrude(height=10,twist=90,slices=${slices},$fn=8)square([2,1]);`);
  expect(new Set(result.vertices.map(point => point[2])).size).toBe(levels);
  expectClosed(result);
});

test("joins projection triangles when coincident endpoints straddle a precision-grid boundary", () => {
  const first: [number, number][] = [[1.385823,2.074027],[1.469911,2.199874],[-1.148049,2.771641]];
  const second: [number, number][] = [[1.469911,2.199874],[1.678458,2.045204],[1.758312,2.142507]];
  const third: [number, number][] = [[1.758312,2.142507],[1.539843,2.304535],[1.469911,2.199874]];
  const execution = booleanRegion("union", { dimension: 2, contours: [first, second] }, { dimension: 2, contours: [third] }, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo([first, second, third].reduce((sum, contour) => sum + regionArea(contour), 0), 8);
    break;
  }
});

test("projects a tessellated sphere within a bounded planar work budget", async () => {
  const scene = (await evaluateScad("projection()sphere(r=5,$fn=48);")).scene;
  const result = await buildGeometry(scene, { maxOperations: 1_000_000 });
  if (result?.dimension !== 2) throw new Error("Expected a projected region");
  const radius = 5 * Math.cos(Math.PI / 48);
  const outline = Array.from({ length: 48 }, (_, i): Vec2 => [Math.cos(i * Math.PI / 24), Math.sin(i * Math.PI / 24)]
    .map(value => Math.round(radius * value * 2 ** 27) / 2 ** 27) as Vec2);
  expect(result.contours.reduce((area, contour) => area + regionArea(contour), 0)).toBeCloseTo(regionArea(outline), 8);
});

test("keeps touching triangle endpoints when near-parallel intersection arithmetic drifts", () => {
  const left: [number, number][][] = [[[0.138617,-0.25933],[0.223976,-0.54072],[0.275897,-0.516163]],[[0.163368,-1.658686],[0.275897,-1.387017],[0.223976,-1.125991]]];
  const right: [number, number][][] = [[[0.169898,-0.854121],[0.223976,-1.125991],[0.252798,-0.833356]],[[0.138617,1.407381],[0.275897,1.387018],[0.325162,1.634686]]];
  const execution = booleanRegion("union", { dimension: 2, contours: left }, { dimension: 2, contours: right }, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo([...left, ...right].reduce((sum, contour) => sum + Math.abs(regionArea(contour)), 0), 8);
    break;
  }
});

test("retains thin exposed slivers when classifying planar Boolean boundaries", () => {
  const left: [number, number][][] = [[[0.294054,2.985554],[0.000002,3],[0.085361,2.985554]]];
  const right: [number, number][][] = [[[0,10],[0.000006,-10],[0.615789,-2.121321]],[[0.371296,-2.942356],[0.3456067444310038,-2.9483626926952904],[0.34590113244,-2.942356]]];
  const execution = booleanRegion("union", { dimension: 2, contours: left }, { dimension: 2, contours: right }, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo(Math.abs(regionArea(right[0]!)) - Math.abs(regionArea(right[1]!)), 8);
    break;
  }
});

test("classifies nearly horizontal shared edges consistently", () => {
  const a: [number, number][] = [[-0.9117873692686449,-0.652630447974305],[-1.098614,-0.870853],[-0.8905007522311503,-0.8708529999999985]];
  const b: [number, number][] = [[-0.833354,-0.870853],[-1.098614,-0.870853],[-1.060658,-1.14805]];
  const execution = booleanRegion("union", { dimension: 2, contours: [a] }, { dimension: 2, contours: [b] }, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.contours.reduce((sum, contour) => sum + regionArea(contour), 0)).toBeCloseTo(Math.abs(regionArea(a)) + Math.abs(regionArea(b)), 8);
    break;
  }
});

test("extrudes holes with almost identical horizontal levels without losing side walls", async () => {
  const result = await mesh("linear_extrude(2) polygon(points=[[-15,-15],[15,-15],[15,15],[-15,15],[0,10],[0.000006,9.999999999999998],[-10,-0.000001999999999946489]],paths=[[0,1,2,3],[4,5,6]]);");
  expect(meshVolume(result)).toBeCloseTo(1799.99994, 7);
  expectClosed(result);
});

test("preserves background modifiers on children, loops and let expressions", async () => {
  const result = await mesh("module ghost(){%children();}difference(){cube(2);ghost()cube(3);}%for(i=[1:2])cube(10);%let(x=2)cube(x);");
  expect(meshVolume(result)).toBeCloseTo(8, 10);
});

test("uses the first root-marked subtree and does not load excluded assets", async () => {
  const scene = (await evaluateScad('import("missing.stl");difference(){cube(10);!cube([2,3,4]);}!cube(20);')).scene;
  const result = await buildGeometry(scene);
  if (result?.dimension !== 3) throw new Error("Expected root solid");
  expect(meshVolume(result)).toBeCloseTo(24, 10);
});

test("applies modifiers to conditional geometry", async () => {
  const result = await mesh("cube(2);%if(true)cube(10);else cube(20);!if(false)cube(30);else cube([2,3,4]);");
  expect(meshVolume(result)).toBeCloseTo(24, 10);
});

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

// Recorded transform matrices from OpenSCAD 2026.11-RC1.
test.each([
  ["rotate(90,0)", "rotate(90)"], ["rotate(90,[1])", "rotate(90)"],
  ["rotate(90,[1,0])", "rotate(90,[1,0,0])"],
  ["translate(1,2,3)", ""], ["translate([1])", ""],
  ["translate([1,undef,3])", ""], ["translate([1,2,3,4])", ""],
  ['scale("x")', ""], ["scale([2])", ""],
  ["scale([2,undef,4])", "scale([2,1,1])"],
  ["scale([2,3])", "scale([2,3,1])"],
  ["mirror(0)", "mirror([1,0,0])"], ["mirror([1,2,undef])", "mirror([1,2,0])"],
  ['rotate("x")', ""], ["rotate(45,[2,undef,4])", "rotate(45,[2,0,1])"],
  ["rotate([10,undef,30])", "rotate([10,30,30])"],
  ["rotate([undef,20,30])", "rotate([20,20,30])"],
  ["rotate([10,20,undef])", "rotate([10,20,0])"],
  ["rotate([10,true,30])", "rotate([10,30,30])"],
  ["rotate([undef,undef,30])", "rotate([30,30,30])"],
  ["rotate([undef,undef,undef,40])", ""],
  ["rotate([10,20,undef,40])", "rotate([10,20,0])"],
  ["multmatrix([[1,0,0,5],[0,1,0,6]])", "translate([5,6,0])"],
  ["multmatrix([[2],[0,3],[0,0,4]])", "scale([2,3,4])"],
  ["multmatrix([[2,undef,0,5],true,[0,0,4],[]])", "translate([5,0,0])scale([2,1,4])"],
  ["multmatrix(5)", ""],
  ["multmatrix([[1,0,0,5],[0,1,0,6],[0,0,1,7],[0,0,0,2]])", "scale(0.5)translate([5,6,7])"]
])("uses native transform defaults for %s", async (operation, equivalent) => {
  const actual = await mesh(operation + "cube([2,3,4]);"), expected = await mesh(equivalent + "cube([2,3,4]);");
  expect(meshBounds(actual)).toEqual(meshBounds(expected));
  expect(meshVolume(actual)).toBeCloseTo(meshVolume(expected), 10);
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

test("normalizes reversed closed polyhedra when building solid Boolean operands", async () => {
  const points = "[[0,0,0],[2,0,0],[0,2,0],[0,0,2]]";
  const faces = [[0,2,1],[0,1,3],[0,3,2],[1,2,3]];
  for (const winding of [faces, faces.map(face => [...face].reverse())]) {
    const solid = `polyhedron(points=${points},faces=${JSON.stringify(winding)});`;
    // Both windings subtract the same tetrahedron in native OpenSCAD.
    const difference = await mesh(`difference(){cube(4);${solid}}`);
    expect(meshVolume(difference)).toBeCloseTo(64 - 4 / 3, 10);
    expectClosed(difference);
    const intersection = await mesh(`intersection(){cube(4);${solid}}`);
    expect(meshVolume(intersection)).toBeCloseTo(4 / 3, 10);
    expectClosed(intersection);
    const sum = await mesh(`minkowski(){${solid}cube();}`);
    expect(meshVolume(sum)).toBeCloseTo(43 / 3, 9);
    expectClosed(sum);
    for (const operands of [`translate([5,0,0])cube(2);${solid}`, `${solid}translate([5,0,0])cube(2);`]) {
      const separate = await mesh(`union(){${operands}}`);
      expect(meshVolume(separate)).toBeCloseTo(8 + 4 / 3, 9);
      expectClosed(separate);
    }
  }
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

function meshCentroid(solid: Mesh): Vec3 {
  const moment: Vec3 = [0, 0, 0];
  let volume = 0;
  for (const face of solid.faces) for (let i = 1; i + 1 < face.vertices.length; i++) {
    const a = solid.vertices[face.vertices[0]!]!, b = solid.vertices[face.vertices[i]!]!, c = solid.vertices[face.vertices[i + 1]!]!;
    const tetrahedron = dot(a, cross(b, c)) / 6;
    volume += tetrahedron;
    for (const axis of [0, 1, 2] as const) moment[axis] += tetrahedron * (a[axis] + b[axis] + c[axis]) / 4;
  }
  return moment.map(value => value / volume) as Vec3;
}

test.each([-90, 90])("matches native volume and centroid for tied diagonals at twist %s", async twist => {
  const result = await mesh(`linear_extrude(height=7,twist=${twist},slices=4,segments=0)square([2,3]);`);
  // OpenSCAD 2021.01 and 2026.11-RC1 OFF output, rounded to six significant digits.
  expect(meshVolume(result)).toBeCloseTo(46.7383415071, 4);
  const centroid = meshCentroid(result), bounds = meshBounds(result);
  const expectedCentroid = twist < 0 ? [-0.3142087699, 1.5710435218, 3.5] : [1.5710435218, 0.3142087699, 3.5];
  for (const axis of [0, 1, 2] as const) expect(centroid[axis]).toBeCloseTo(expectedCentroid[axis]!, 5);
  expect(bounds.min).toEqual(twist < 0 ? [-3, 0, 0] : [0, -2, 0]);
  expect(bounds.max).toEqual(twist < 0 ? [2, 3.5370054622640397, 7] : [3.5370054622640397, 3, 7]);
  expectClosed(result);
});

test.each([-90, 90])("keeps tied hole diagonals consistent with the removed solid at twist %s", async twist => {
  const extrude = `linear_extrude(height=7,twist=${twist},slices=4,segments=0)`;
  const outer = await mesh(extrude + "square(10,center=true);");
  const hole = await mesh(extrude + "square([2,3]);");
  const hollow = await mesh(extrude + "difference(){square(10,center=true);square([2,3]);}");
  const outerVolume = meshVolume(outer), holeVolume = meshVolume(hole), hollowVolume = meshVolume(hollow);
  expect(hollowVolume).toBeCloseTo(outerVolume - holeVolume, 8);
  const outerCentroid = meshCentroid(outer), holeCentroid = meshCentroid(hole), hollowCentroid = meshCentroid(hollow);
  for (const axis of [0, 1, 2] as const) {
    expect(hollowCentroid[axis]).toBeCloseTo((outerVolume * outerCentroid[axis] - holeVolume * holeCentroid[axis]) / hollowVolume, 8);
  }
  expect(meshBounds(hollow)).toEqual(meshBounds(outer));
  expectClosed(hollow);
});

test("extrudes along a normalized direction while preserving the profile plane", async () => {
  for (const [v, direction] of [["[1,0,1]", [1,0,1]], ["[1,2,3]", [1,2,3]], ["[0,0,2]", [0,0,1]],
    ["[1,undef,2]", [1,0,1]], ["[1,2]", [0,0,1]], ["4", [0,0,1]]] as const) {
    const length = Math.hypot(...direction), unit = direction.map(n => n / length);
    for (const center of [false, true]) {
      const result = await mesh(`linear_extrude(height=10,v=${v},center=${center})square([2,3]);`);
      expect(meshVolume(result)).toBeCloseTo(60 * unit[2]!, 8);
      const bounds = meshBounds(result);
      for (const axis of [0,1,2] as const) {
        expect(bounds.min[axis]).toBeCloseTo(center ? -5 * unit[axis]! : 0, 8);
        expect(bounds.max[axis]).toBeCloseTo([2,3,0][axis]! + (center ? 5 : 10) * unit[axis]!, 8);
      }
      expectClosed(result);
    }
  }
  for (const v of ["[1,0,0]", "[0,0,-1]", "[0,0,0]"]) {
    const result = await buildGeometry((await evaluateScad(`linear_extrude(10,v=${v})square(2);`)).scene);
    expect(result).toEqual({dimension:3,vertices:[],faces:[]});
  }
  for (const twist of [-90, 90]) {
    const twisted = await mesh(`linear_extrude(10,v=[1,0,1],center=true,twist=${twist},slices=3)square([2,3]);`);
    expect(meshVolume(twisted)).toBeCloseTo(45.54037584, 3);
    expectClosed(twisted);
  }
});

test("refines twisted extrusion edges without breaking equal-edge symmetry", async () => {
  const sideVertices = (solid: Mesh): number => new Set(solid.faces
    .filter(face => new Set(face.vertices.map(i => solid.vertices[i]![2])).size > 1)
    .flatMap(face => face.vertices)).size;
  for (const [segments, vertices, volume] of [["undef",24,64.4038834],["0",16,68.1538818],
    ["5",16,68.1538818],["6",24,64.4038834],["7",24,64.4038834],["8",32,62.7372260]] as const) {
    const result = await mesh(`linear_extrude(10,twist=90,slices=3,segments=${segments})square([2,3]);`);
    expect(sideVertices(result), segments).toBe(vertices);
    expect(meshVolume(result), segments).toBeCloseTo(volume, 3);
    expectClosed(result);
  }
  const narrow = await mesh("linear_extrude(10,twist=90,slices=3)square([1,7]);");
  expect(sideVertices(narrow)).toBe(40);
  const capped = await mesh("linear_extrude(10,twist=90,slices=3,$fa=30,$fs=0.1)square([2,3]);");
  expect(sideVertices(capped)).toBe(48);
});

test("keeps cap triangulation out of twisted extrusion side profiles", async () => {
  for (const [profile, volume] of [["rotate(30)square([2,3]);",68.1538818],
    ["polygon([[0,0],[4,1],[2,3]]);",63.6004257],
    ["difference(){square(5);translate([1,1])square(3);}",194.5217391]] as const) {
    const result = await mesh("linear_extrude(10,twist=90,slices=3,segments=0)" + profile);
    expect(meshVolume(result), profile).toBeCloseTo(volume, 3);
    expectClosed(result);
  }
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

test("uses the native legacy phase only when a revolution angle and start are unspecified", async () => {
  for (const [parameters, start] of [["", 180], ["angle=undef,", 180], ["angle=360,", 0], ["angle=-360,", 0], ["start=0,", 0], ["start=45,", 45], ["angle=360,start=45,", 45]] as const) {
    const result = await mesh(`rotate_extrude(${parameters}$fn=5)translate([3,0])square([1,2]);`);
    const angles = Array.from({length:5}, (_, i) => (start + i * 72) * Math.PI / 180);
    const bounds = meshBounds(result);
    expect(bounds.min[0]).toBeCloseTo(Math.min(...angles.map(a => 4 * Math.cos(a))), 9);
    expect(bounds.max[0]).toBeCloseTo(Math.max(...angles.map(a => 4 * Math.cos(a))), 9);
    expect(bounds.min[1]).toBeCloseTo(Math.min(...angles.map(a => 4 * Math.sin(a))), 9);
    expect(bounds.max[1]).toBeCloseTo(Math.max(...angles.map(a => 4 * Math.sin(a))), 9);
    expectClosed(result);
  }
});

test("triangulates polyhedron faces using native inward input winding", async () => {
  const result = await mesh("polyhedron(points=[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[1,1,3]],faces=[[0,1,2,3],[4,1,0],[4,2,1],[4,3,2],[4,0,3]]);");
  expectClosed(result);
  expect(meshVolume(result)).toBeCloseTo(4, 9);
});

test("bounds convex hull work for dense Minkowski point clouds", async () => {
  const scene = (await evaluateScad("minkowski(){sphere(3,$fn=24);sphere(2,$fn=24);}")).scene;
  const result = await buildGeometry(scene, {maxOperations:2_000_000});
  expect(result?.dimension).toBe(3);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  const expected = await mesh("sphere(5,$fn=24);");
  expect(meshVolume(result)).toBeCloseTo(meshVolume(expected), 7);
  expect(meshBounds(result)).toEqual(meshBounds(expected));
  expectClosed(result);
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
  expect(meshVolume(shadow)).toBeCloseTo(8 * Math.round(Math.SQRT2 * 2 ** 27) / 2 ** 27, 8);
});

test("offsets polygon boundaries and removes eroded-away regions", async () => {
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=1) square(2);"))).toBeCloseTo(32,8);
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=-0.5) square(2);"))).toBeCloseTo(2,8);
  expect(meshVolume(await mesh("linear_extrude(2) offset(delta=-2) square(2);"))).toBeCloseTo(0,8);
  const rounded = await mesh("linear_extrude(2) offset(r=1,$fn=8) square(2);");
  // Constructed offset coordinates round to OpenSCAD's 2^-27 planar grid.
  expect(meshVolume(rounded)).toBeCloseTo(24+4*Math.SQRT2,6);
});

test.each([1, 20, 40])("offsets %s separated profiles within a linear operation budget", async count => {
  const { scene } = await evaluateScad(`linear_extrude(1) offset(delta=0.5) for(i=[0:${count - 1}])translate([i*4,0])circle(1,$fn=12);`);
  const result = await buildGeometry(scene, { maxOperations: count * 25_000 });
  if (result?.dimension !== 3) throw new Error("Expected solid");
  // A miter offset increases each regular polygon's apothem by the distance.
  const apothem = Math.cos(Math.PI / 12) + 0.5;
  expect(meshVolume(result) / count).toBeCloseTo(12 * Math.tan(Math.PI / 12) * apothem * apothem, 6);
  expectClosed(result);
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
  expect(meshVolume(result)).toBeCloseTo(30.6274169979695,6);
});

test.each([
  ["polygon([[0,0],[10,0],[0,1]]);", 1, false, 48.20473916178662],
  ["polygon([[0,0],[10,0],[0,1]]);", 1, true, 29.668469918996557],
  ["polygon([[0,0],[10,0],[10,8],[5,8],[5,2],[4,8],[0,8]]);", 1, false, 120],
  ["polygon([[0,0],[10,0],[10,8],[5,8],[5,2],[4,8],[0,8]]);", -1, false, 33.917237520217896],
  ["polygon([[0,0],[10,0],[10,8],[5,8],[5,2],[4,8],[0,8]]);", -1, true, 33.9552704264899],
  ["difference(){square(12);translate([1,1])polygon([[0,0],[10,0],[0,1]]);}", 1, false, 196],
  ["difference(){square(12);translate([1,1])polygon([[0,0],[10,0],[0,1]]);}", -1, false, 84.95012521743774],
] as const)("keeps offset joins on exposed boundaries: %s delta=%s chamfer=%s", async (shape, delta, chamfer, volume) => {
  // Volumes recorded from OpenSCAD 2026.11-RC1 binary STL exports.
  const result = await mesh(`linear_extrude(1) offset(delta=${delta},chamfer=${chamfer}) ${shape}`);
  expect(meshVolume(result)).toBeCloseTo(volume, 5);
  expectClosed(result);
});

test.each(["mirror([1,0])", "scale([-1,1])", "rotate([180,0,0])"])("preserves offset boundaries after a 2D reflection: %s", async transform => {
  const expanded = await mesh(`linear_extrude(1) offset(delta=1) ${transform} polygon([[0,0],[10,0],[0,1]]);`);
  expect(meshVolume(expanded)).toBeCloseTo(48.20473916178662, 5);
  expectClosed(expanded);
  const hole = await mesh(`linear_extrude(1) offset(delta=-1) ${transform} difference(){square(12);translate([1,1])polygon([[0,0],[10,0],[0,1]]);}`);
  expect(meshVolume(hole)).toBeCloseTo(84.95012521743774, 5);
  expectClosed(hole);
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
