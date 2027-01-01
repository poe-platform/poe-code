import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshVolume } from "./index.js";

// Both OpenSCAD 2026.11-RC1 backends produce a closed union with volume
// 29566.4. The polygon's input-grid rounding places its upper edge just above
// the box; constructing the box through hull() must not erase that boundary.
test.each([false, true])("joins a rounded extrusion to a box with hull=%s", async hull => {
  const mesh = await buildGeometry((await evaluateScad(`
    ${hull ? "hull()" : ""} translate([-80,0,0]) cube([80,80,4.6]);
    translate([0,16,0]) rotate([-90,0,0]) linear_extrude(16)
      polygon([[2,0],[3,-1],[0,-4.6],[-4.6,-4.6],[-4.6,0]]);
  `)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  const balances = new Map<string, number>();
  for (const face of mesh.faces) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!;
    const key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  expect([...balances.values()].filter(value => value !== 0)).toEqual([]);
  expect(meshVolume(mesh)).toBeCloseTo(29566.4, 5);
});
