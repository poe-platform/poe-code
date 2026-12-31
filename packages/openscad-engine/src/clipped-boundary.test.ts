import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";

test.each([0.1, 1, 10])("keeps clipped hull boundaries closed at scale %s", async scale => {
  const source = `
    difference() {
      union() {
        hull() {
          rotate([0,0,90]) cylinder(h=4,r=14,center=true,$fn=100);
          mirror() translate([12.4,14,2]) union() {
            translate([-2.6,-5,-5.6]) cube([5.2,5,5.6]);
            translate([0,-2.5,-5.6]) rotate([90,0,0]) cylinder(h=5,r=2.6,center=true,$fn=100);
          }
        }
        translate([0,14,2]) translate([-4.75,-28,-6.75]) cube([9.5,28,6.75]);
      }
      translate([0,0,-27]) rotate([0,0,45]) union() {
        union() {
          rotate([0,0,90]) translate([9.5,0,0]) cylinder(h=50,r=3.3000000000000003,center=true,$fn=100);
          mirror([0,1,0]) rotate([0,0,90]) translate([9.5,0,0]) cylinder(h=50,r=3.3000000000000003,center=true,$fn=100);
        }
        rotate([0,0,90]) union() {
          rotate([0,0,90]) translate([7.95,0,0]) cylinder(h=50,r=3.3000000000000003,center=true,$fn=100);
          mirror([0,1,0]) rotate([0,0,90]) translate([7.95,0,0]) cylinder(h=50,r=3.3000000000000003,center=true,$fn=100);
        }
      }
    }
  `;
  const geometry = await buildGeometry((await evaluateScad(`scale(${scale})${source}`)).scene);
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  const edges = new Map<string, number>();
  for (const face of geometry.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...edges.values()].filter(balance => balance !== 0)).toEqual([]);
});
