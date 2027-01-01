import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, exportCsg, type ScadValue } from "./index.js";

const sources = [
  "difference(){cube([4,5,6]);translate([1,1,-1])cube([2,3,8]);}",
  "$fn=12;module p(x){translate([x,0,0])cylinder(d=2,h=3);}for(x=[0:3:6])p(x);",
  "linear_extrude(3)difference(){square([10,8]);translate([2,2])square([6,4]);}",
  "color([1,0,0,0.5])translate([1.23456789,0,0])cube(2);",
  "!translate([3,0,0])cube(2);cube(20);",
  "%cube(10);#sphere(2,$fn=12);",
  String.raw`text("a\n\"\\\t\u0001😀");`,
  "cube([1/0,0/0,-1/0]);",
  "cube([1:2:5]);cube(object(a=[1,2],b=true));"
];

test.each(sources)("roundtrips evaluated model geometry: %s", async source => {
  const original = await evaluateScad(source);
  const exported = await exportCsg(original.scene);
  const roundtrip = await evaluateScad(exported);
  expect(await buildGeometry(roundtrip.scene)).toEqual(await buildGeometry(original.scene));
});

test("retains exact coordinates and the volume of an evaluated model", async () => {
  const original = await evaluateScad("translate([1.23456789,0,0])difference(){cube([4,5,6]);translate([1,1,-1])cube([2,3,8]);}");
  const exported = await exportCsg(original.scene);
  const roundtrip = await evaluateScad(exported);
  const geometry = await buildGeometry(roundtrip.scene);
  expect(geometry?.dimension).toBe(3);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(geometry)).toBeCloseTo(84, 10);
  expect(roundtrip.scene[0]?.parameters.v).toEqual([1.23456789,0,0]);
});

test.each([
  "triangles=f",
  "faces=undef,triangles=f",
  "faces=f,triangles=[]",
  "faces=[],triangles=f"
])("exports legacy polyhedron faces using the current CSG parameter: %s", async parameters => {
  const original = await evaluateScad(`f=[[0,2,1],[0,1,3],[1,2,3],[2,0,3]];
    polyhedron(points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],${parameters});`);
  const exported = await exportCsg(original.scene);
  // OpenSCAD 2026.11 no longer accepts triangles=; faces= works in both
  // current and older versions, with the same precedence as our evaluator.
  expect(exported).not.toContain("triangles =");
  expect(exported).toContain("faces =");
  const roundtrip = await evaluateScad(exported);
  expect(await buildGeometry(roundtrip.scene)).toEqual(await buildGeometry(original.scene));
});

test("exports an empty scene without invoking geometry", async () => {
  expect(await exportCsg([])).toBe("\n");
});

test("preserves string controls and external asset references without loading them", async () => {
  const original = await evaluateScad(String.raw`text("a\n\"\\\t\u0001😀"); import("parts/part.stl");`);
  const roundtrip = await evaluateScad(await exportCsg(original.scene));
  expect(roundtrip.scene.map(node => node.parameters)).toEqual(original.scene.map(node => node.parameters));
});

test("enforces UTF-8 output and operation limits", async () => {
  const { scene } = await evaluateScad('text("😀é");');
  const source = await exportCsg(scene), bytes = new TextEncoder().encode(source).length;
  expect(await exportCsg(scene, { maxOutputBytes: bytes })).toBe(source);
  await expect(exportCsg(scene, { maxOutputBytes: bytes - 1 })).rejects.toThrow("output byte limit");
  await expect(exportCsg(scene, { maxOperations: 1 })).rejects.toThrow("operation limit");
});

test("cancels while writing a large scene", async () => {
  const { scene } = await evaluateScad("cube();"), controller = new AbortController(), reason = new Error("stop CSG export");
  const pending = exportCsg(Array.from({ length: 20000 }, () => scene[0]!), { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(pending).rejects.toBe(reason); } finally { clearTimeout(timer); }
});

test("rejects cyclic value and node graphs within a bounded depth", async () => {
  const { scene } = await evaluateScad("union()cube();");
  scene[0]!.children.push(scene[0]!);
  await expect(exportCsg(scene)).rejects.toThrow("nesting limit");
  const value: ScadValue[] = []; value.push(value);
  await expect(exportCsg([{ ...scene[0]!, operation: "cube", parameters: { size: value }, children: [] }])).rejects.toThrow("nesting limit");
});

test("rejects executable parameter values and invalid operation names", async () => {
  const { scene } = await evaluateScad("cube(function() 2);");
  await expect(exportCsg(scene)).rejects.toThrow("cannot serialize function values");
  await expect(exportCsg([{ ...scene[0]!, operation: "cube(); include <outside.scad>" }])).rejects.toThrow("Unsupported CSG operation");
});

test.each(["\0", "\ud800", "\udfff"])("rejects string characters that SCAD source cannot preserve: %j", async text => {
  const { scene } = await evaluateScad('text("");');
  await expect(exportCsg([{ ...scene[0]!, parameters: { text } }])).rejects.toThrow("cannot represent string character");
});
