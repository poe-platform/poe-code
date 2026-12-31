import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { cross, meshBounds, meshVolume, subtract } from "./mesh.js";
import type { Diagnostic } from "./ast.js";

// Analytic areas and perimeters, matching OpenSCAD 2021.01 and 2026.11-RC1.
const profiles = [
  { name: "rectangle", source: "square([2,3]);", area: 6, perimeter: 10, min: [0, 0, 0], max: [21, 3, 1] },
  { name: "triangle", source: "polygon([[0,0],[3,0],[0,2]]);", area: 3, perimeter: 5 + Math.sqrt(13), min: [0, 0, 0], max: [21, 2, 1] },
  { name: "diamond", source: "circle(r=2,$fn=4);", area: 8, perimeter: 8 * Math.SQRT2, min: [-2, -2, 0], max: [21, 2, 1] }
];

for (const scale of [1, 2]) for (const profile of profiles) {
  const child = profile.source;
  test.each([
    ["direct", child],
    ["disabled before", `*cube(2);${child}`],
    ["disabled after", `${child}*cube(2);`],
    ["background before", `%cube(2);${child}`],
    ["background after", `${child}%cube(2);`],
    ["conditional", `if(true){${child}}`],
    ["absent sibling", `${child}if(false)cube(2);`],
    ["module", `module piece(){${child}}piece();`],
    ["loop", `for(i=[0:0]){${child}}`]
  ])(`preserves a single 2D Minkowski ${profile.name} at scale ${scale}: %s`, async (_name, children) => {
    const diagnostics: Diagnostic[] = [];
    const evaluated = await evaluateScad(`scale(${scale}){linear_extrude(1)minkowski(){${children}}translate([20,0,0])cube(1);}`);
    expect(evaluated.diagnostics).toEqual([]);
    const geometry = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    if (geometry?.dimension !== 3) throw new Error("Expected a solid");
    expect(meshVolume(geometry)).toBeCloseTo((profile.area + 1) * scale ** 3, 6);
    const bounds = meshBounds(geometry);
    for (let axis = 0; axis < 3; axis++) {
      expect(bounds.min[axis]).toBeCloseTo(profile.min[axis]! * scale, 6);
      expect(bounds.max[axis]).toBeCloseTo(profile.max[axis]! * scale, 6);
    }
    const bytes = await exportGeometry(geometry, { format: "off" });
    const imported = await buildGeometry((await evaluateScad('import("out.off");')).scene, { readFile: async () => bytes });
    if (imported?.dimension !== 3) throw new Error("Expected an exported solid");
    expect(meshVolume(imported)).toBeCloseTo((profile.area + 1) * scale ** 3, 6);
    const surface = imported.faces.reduce((sum, face) => {
      const [a, b, c] = face.vertices.map(index => imported.vertices[index]!);
      return sum + Math.hypot(...cross(subtract(b!, a!), subtract(c!, a!))) / 2;
    }, 0);
    expect(surface).toBeCloseTo((2 * profile.area + profile.perimeter + 6) * scale ** 2, 6);
    expect(diagnostics).toEqual([]);
  });
}

// Recorded native control volumes include a separate unit cube at x=20.
for (const scale of [1, 2]) test.each([
  ["3D single", "minkowski(){cube([2,3,4]);}", 25, 0],
  ["3D pair", "minkowski(){cube([2,3,4]);translate([3,0,0])cube([1,3,4]);}", 145, 0],
  ["3D all empty", "minkowski(){cube(0);sphere(0);}", 1, 0],
  ["2D pair", "linear_extrude(1)minkowski(){square([2,3]);square([1,3]);}", 19, 0],
  ["2D mixed", "linear_extrude(1)minkowski(){square([2,3]);cube(2);}", 1, 2],
  ["2D zero area", "linear_extrude(1)minkowski(){square([2,3]);square(0);}", 1, 0]
] as const)(`preserves Minkowski controls at scale ${scale}: %s`, async (_name, source, volume, warnings) => {
  const diagnostics: Diagnostic[] = [];
  const evaluated = await evaluateScad(`scale(${scale}){${source}translate([20,0,0])cube(1);}`);
  expect(evaluated.diagnostics).toEqual([]);
  const geometry = await buildGeometry(evaluated.scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (geometry?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(geometry)).toBeCloseTo(volume * scale ** 3, 6);
  expect(diagnostics).toHaveLength(warnings);
  for (const diagnostic of diagnostics) expect(diagnostic.severity).toBe("warning");
});
