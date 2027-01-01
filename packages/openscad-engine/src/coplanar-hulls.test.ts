import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume, renderImage, exportHtml } from "./index.js";

test("orients hull half-spaces independently of rounded horizon cross products", async () => {
  const result = await buildGeometry((await evaluateScad(`$fn=75;rotate([0,-12,0]){
    translate([-.1,9.5,10.6])rotate([0,90,0])cylinder(h=200,r=9.5);
    hull(){
      cube([3,1,6]);
      translate([1.5,-.5,6.5])rotate([0,90,90])cylinder(h=118,r=1.5);
      intersection(){cube([3,133,8]);translate([1.5,117,-5])rotate([0,90,0])
        rotate_extrude()translate([11.5,0])circle(1.5);}
    }
  }`)).scene);
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(result)).toBeCloseTo(59274.006840556816, 5);
  expect((await renderImage(result, { width: 32, height: 32 })).pixels.length).toBe(32 * 32 * 4);
  expect(await exportHtml(result)).toContain("<canvas");
  const edges = new Map<string, number>();
  for (const face of result.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});

test("joins a thin polygon hull to a tapered hull containing the same profile", async () => {
  const source = `$fn=64;
    module profile(top=6.015659069332759,x=13.568973951169758){
      linear_extrude(.0001)polygon([[0,0],[0,top-1],[1,top],[x,top],
        [15.356860559256083,2],[15.356860559256083,0]]);
    }
    hull(){translate([0,0,1.5625])profile();}
    translate([0,0,1.5625])hull(){profile();translate([0,0,1.5625])profile(6,13.575945818021939);}
  `;
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const edges = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(n => n !== 0)).toEqual([]);
});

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
