import { expect, test } from "vitest";
import { evaluateScad, buildGeometry } from "./index.js";

test.each([0.1, 1, 10])("joins a tilted cylinder to its containing hull at scale %s", async scale => {
  const source = `
    $fn=80;
    module end() { translate([3.6,0,17.4097]) rotate([0,12,0]) cylinder(r=0.17999999999999994,h=0.1); }
    union() {
      translate([0,0,-0.02]) hull() {
        translate([2.8,0,16.4934]) rotate([0,10,0]) cylinder(r=0.7679999999999998,h=0.1);
        end();
      }
      translate([0,0,-0.02]) hull() { end(); }
    }
  `;
  const mesh = await buildGeometry((await evaluateScad(`scale(${scale}){${source}}`)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(mesh.faces.length).toBeGreaterThan(0);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});

test("joins a hull of narrow cylinders to a much larger support", async () => {
  const source = `
    $fn=30;
    union() {
      translate([0,0,16]) cube([276,16,30]);
      translate([92,16,16]) rotate([0,90,0]) hull() {
        cylinder(r=0.001,h=11.75,center=true);
        translate([-30,0,0]) cylinder(r=0.001,h=11.75,center=true);
        translate([0,76,0]) cylinder(r=0.001,h=11.75,center=true);
      }
    }
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(mesh.faces.length).toBeGreaterThan(0);
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});
