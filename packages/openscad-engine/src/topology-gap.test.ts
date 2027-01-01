import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";
import native from "./topology-gap.native.json" with { type: "json" };

test.each(native.cases.flatMap(row => [0.1, 1, 10].map(scale => ({ ...row, scale }))))(
  "preserves separate closed surfaces for $name at scale $scale", async ({ source, volume, scale }) => {
  const result = await buildGeometry((await evaluateScad(`scale(${scale})${source}`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result) / scale ** 3).toBeCloseTo(volume, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) {
    // Every face stays on its own side of the positive gap. Balanced edges
    // alone would also accept a mesh that had welded the two slabs together.
    const sides = face.vertices.map(index => result.vertices[index]![0] > 2 * scale);
    expect(sides.every(side => side === sides[0])).toBe(true);
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
  expect(result.vertices.some(point => point[0] === 2 * scale)).toBe(true);
  expect(Math.min(...result.vertices.filter(point => point[0] > 2 * scale).map(point => point[0]))).toBeGreaterThan(2 * scale);
});

test.each([4, 32, 128])("bounds repair work for %i disjoint holed cells", async count => {
  const source = `for(i=[0:${count - 1}])translate([i*2.000000001,0,0])difference(){cube([2,2,1]);translate([.75,.625,0])cube([.5,.75,1]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene, { maxOperations: count * (2000 + 1000 * Math.ceil(Math.log2(count))) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(count * 3.625, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each(["difference", "intersection"])("repairs rounded intersections from a large %s cutter", async operation => {
  const source = `${operation}(){for(i=[0:3])translate([i*2.00000001,0,0])difference(){cube([2,2,1]);translate([.75,.625,0])cube([.5,.75,1]);}translate([-1,-1,-1])cube([100000,100000,1.5]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(7.25, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each([Number.EPSILON, 1e-14, 1e-10, 1e-8])("keeps a nested union closed across a %s gap", async gap => {
  const source = `union(){union(){cube(1);translate([${1 + gap},0,0])cube(1);}translate([-.5,.8,0])cube([1.5,.2,2]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(2.4, 10);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each([
  { transform: "translate([5,-7,3])", determinant: 1 },
  { transform: "rotate([17,23,31])", determinant: 1 },
  { transform: "scale([.5,2,3])", determinant: 3 },
  { transform: "mirror([1,0,0])", determinant: 1 },
  { transform: "multmatrix([[1,.25,0,0],[0,1,.5,0],[0,0,1,0],[0,0,0,1]])", determinant: 1 },
].flatMap(row => [
  { ...row, operation: "union", volume: 2.4 },
  { ...row, operation: "difference", volume: 1.8 },
  { ...row, operation: "intersection", volume: .2 },
]))("retains a positive gap through $transform and $operation", async ({ transform, determinant, operation, volume }) => {
  const source = `${operation}(){${transform}union(){cube(1);translate([1.0000000001,0,0])cube(1);}${transform}translate([-.5,.8,0])cube([1.5,.2,2]);}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result) / determinant).toBeCloseTo(volume, 9);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each([
  { operation: "union", volume: 2.4 },
  { operation: "difference", volume: .4 },
  { operation: "intersection", volume: .2 },
])("routes a separated right operand through $operation", async ({ operation, volume }) => {
  const source = `${operation}(){translate([-.5,.8,0])cube([1.5,.2,2]);union(){cube(1);translate([1.0000000001,0,0])cube(1);}}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 9);
});

test.each([Number.EPSILON, 1e-10].flatMap(gap => [
  { gap, operation: "union", volume: 2.7 - .2 * gap },
  { gap, operation: "difference", volume: 1.7 - .2 * gap },
  { gap, operation: "intersection", volume: .3 + .2 * gap },
]))("partitions separate operands for $operation across a $gap gap", async ({ gap, operation, volume }) => {
  const source = `${operation}(){union(){cube(1);translate([${1 + gap},0,0])cube(1);}union(){translate([-.5,.8,0])cube([1.5,.2,2]);translate([1.5,.8,0])cube([1,.2,2]);}}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 9);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each([
  ...[Number.EPSILON, 1e-14, 1e-10].map(gap => ({ gap, operation: "union", volume: 2.64 })),
  ...[Number.EPSILON, 1e-14, 1e-10].flatMap(gap => [
    { gap, operation: "difference", volume: 1.64 },
    { gap, operation: "intersection", volume: .36 },
  ]),
])("clips staggered separated groups with $operation across a $gap gap", async ({ gap, operation, volume }) => {
  const source = `${operation}(){union(){cube(1);translate([${1 + gap},.5,0])cube(1);}union(){translate([-.5,.8,0])cube([1.5,.2,2]);translate([.8,1.3,0])cube([1,.2,2]);}}`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test("keeps staggered slabs closed when the connecting wall nearly shares an end plane", async () => {
  const source = `translate([-75.6,39,0]){
    union(){
      union(){
        translate([131.6,-39.4,0])cube([19.6,.8,15.8]);
        translate([131.6,-48.65,.8])translate([0,0,-.8])cube([19.6,9.25,15.8]);
      }
      translate([131.6,-57.900000000000006,.8])translate([0,0,-.8])cube([19.6,9.25,15.8]);
    }
    translate([150.4,-58.699999999999996,0])cube([.8,20.1,15.8]);
  }`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(5986.936, 8);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test.each([false, true])("retains facing surfaces in a narrow-gap union with reversed operands: %s", async reversed => {
  const groups = [
    "union(){cube(1);translate([1.0000000000000002,.5,0])cube(1);}",
    "union(){translate([-.5,.8,0])cube([1.5,.2,2]);translate([.8,1.3,0])cube([1,.2,2]);}",
  ];
  if (reversed) groups.reverse();
  const result = await buildGeometry((await evaluateScad(`union(){${groups.join("")}}`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // OpenSCAD 2026.11-RC1: the gap keeps a pair of facing surfaces even
  // though their separation is smaller than the usual clipping tolerance.
  expect(meshVolume(result)).toBeCloseTo(2.64, 10);
  let area = 0;
  for (const face of result.faces) {
    const a = result.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = result.vertices[face.vertices[i]!]!.map((n, j) => n - a[j]!);
      const c = result.vertices[face.vertices[i + 1]!]!.map((n, j) => n - a[j]!);
      area += Math.hypot(b[1]! * c[2]! - b[2]! * c[1]!, b[2]! * c[0]! - b[0]! * c[2]!, b[0]! * c[1]! - b[1]! * c[0]!) / 2;
    }
  }
  expect(area).toBeCloseTo(19.48, 10);
});

test("retains an internal gap when a separated group joins a connected solid", async () => {
  const source = `union(){
    union(){cube(1);translate([1,.5,0])cube(1);translate([2,1,0])cube(1);translate([3.0000000000000004,1.5,0])cube(1);}
    translate([1.5,1.8,0])cube([1.5,.2,2]);
  }`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(4.4, 10);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test("preserves the caps across a narrow gap in stacked polygonal cylinders", async () => {
  const source = `$fn=25;
    for(p=[[18.22222222222222,13.025],[17.77777777777778,12.5],[17.333333333333336,12.025],[16.88888888888889,11.6]])
      translate([0,0,p[0]])cylinder(h=.4444444444444445,r=p[1]);`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  let area = 0;
  for (const face of result.faces) {
    const a = result.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = result.vertices[face.vertices[i]!]!.map((n, j) => n - a[j]!);
      const c = result.vertices[face.vertices[i + 1]!]!.map((n, j) => n - a[j]!);
      area += Math.hypot(b[1]! * c[2]! - b[2]! * c[1]!, b[2]! * c[0]! - b[0]! * c[2]!, b[0]! * c[1]! - b[1]! * c[0]!) / 2;
    }
  }
  // Three touching layers form one stepped solid; the fourth has two caps
  // separated from it by a positive gap. The exposed cap area is analytic.
  const caps = 25 * (13.025 ** 2 + 11.6 ** 2) * Math.sin(2 * Math.PI / 25);
  const sides = 50 * (13.025 + 12.5 + 12.025 + 11.6) * Math.sin(Math.PI / 25) * .4444444444444445;
  expect(area).toBeCloseTo(caps + sides, 8);
});

test.each([
  { operation: "union", volume: 6.2, area: 53.8 },
  { operation: "difference", volume: 2.6, area: 16.4 },
  { operation: "intersection", volume: .4, area: 5.6 },
])("retains a descendant gap while a distant component crosses the $operation cutter", async ({ operation, volume, area }) => {
  const source = `${operation}(){
    union(){translate([0,0,-10])cube(1);union(){cube(1);translate([1.0000000000000002,.5,0])cube(1);}}
    translate([-.5,.8,-10])cube([1.5,.2,12]);
  }`;
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  // Analytic cube/wall results, also checked with OpenSCAD 2026.11-RC1.
  expect(meshVolume(result)).toBeCloseTo(volume, 10);
  let actualArea = 0;
  const balances = new Map<string, number>();
  for (const face of result.faces) {
    const a = result.vertices[face.vertices[0]!]!;
    for (let i = 1; i + 1 < face.vertices.length; i++) {
      const b = result.vertices[face.vertices[i]!]!.map((n, j) => n - a[j]!);
      const c = result.vertices[face.vertices[i + 1]!]!.map((n, j) => n - a[j]!);
      actualArea += Math.hypot(b[1]! * c[2]! - b[2]! * c[1]!, b[2]! * c[0]! - b[0]! * c[2]!, b[0]! * c[1]! - b[1]! * c[0]!) / 2;
    }
    for (let i = 0; i < face.vertices.length; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(actualArea).toBeCloseTo(area, 10);
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test("finds a descendant gap in the right union operand", async () => {
  const result = await buildGeometry((await evaluateScad(`union(){
    translate([-.5,.8,-10])cube([1.5,.2,12]);
    union(){translate([0,0,-10])cube(1);union(){cube(1);translate([1.0000000000000002,.5,0])cube(1);}}
  }`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(6.2, 10);
});

test.each([
  { operation: "union", volume: 8.44 },
  { operation: "difference", volume: 2.44 },
  { operation: "intersection", volume: .56 },
])("retains descendant gaps when separate cutters straddle them in $operation", async ({ operation, volume }) => {
  const result = await buildGeometry((await evaluateScad(`${operation}(){
    union(){translate([0,0,-10])cube(1);union(){cube(1);translate([1.0000000000000002,.5,0])cube(1);}}
    union(){translate([-.5,.8,-10])cube([1.5,.2,12]);translate([.8,1.3,-10])cube([1,.2,12]);}
  }`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(volume, 10);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});

test("retains component partitions when a touching solid joins across a wide gap", async () => {
  const result = await buildGeometry((await evaluateScad(`union(){
    union(){cube(1);union(){translate([1,0,0])cube(1);translate([11.000000000000002,0,0])cube(1);}}
    translate([0,0,10])union(){translate([10,0,0])cube(1);translate([11.000000000000002,.5,0])cube(1);}
    translate([9.5,.8,0])cube([1.5,.2,12]);
  }`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(8.4, 10);
  const balances = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(balance => balance !== 0)).toEqual([]);
});
