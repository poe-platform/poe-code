import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshBounds, meshVolume } from "./index.js";

const drawing = new TextEncoder().encode([0,"SECTION",2,"ENTITIES",0,"LWPOLYLINE",8,"selected",90,4,70,1,10,0,20,0,10,4,20,0,10,4,20,2,10,0,20,2,0,"ENDSEC",0,"EOF"].join("\n") + "\n");

// Recorded OpenSCAD 2021.01 OFF exports. Legacy file extrusion scales the
// imported DXF as well as the extrusion's top profile.
test.each([
  'linear_extrude(file="drawing.data",layer="selected",height=4,origin=[1,2],scale=3)assert(false);',
  'dxf_linear_extrude(file="drawing.data",layer="selected",height=4,origin=[1,2],scale=3);',
  'linear_extrude("drawing.data","selected",4,[1,2],3);',
  'dxf_linear_extrude("drawing.data","selected",4,[1,2],3);'
])("imports and tapers a legacy DXF profile: %s", async source => {
  const evaluated = await evaluateScad(source, { filename: "/models/main.scad" });
  expect(evaluated.diagnostics).toEqual([]);
  const files: string[] = [];
  const mesh = await buildGeometry(evaluated.scene, { readFile: async file => { files.push(file); return drawing; } });
  expect(files).toEqual(["/models/drawing.data"]);
  if (mesh?.dimension !== 3) throw new Error("Expected extrusion");
  expect(meshVolume(mesh)).toBeCloseTo(1248, 8);
  expect(meshBounds(mesh)).toEqual({ min: [-9,-18,0], max: [27,0,4] });
  const csg = await exportCsg(evaluated.scene, { filename: "/export/model.csg" });
  const roundtrip = await evaluateScad(csg, { filename: "/export/model.csg" });
  expect(await buildGeometry(roundtrip.scene, { readFile: async () => drawing })).toEqual(mesh);
});

test.each([
  'rotate_extrude(file="drawing.data",layer="selected",origin=[-1,0],scale=3,$fn=12)assert(false);',
  'dxf_rotate_extrude(file="drawing.data",layer="selected",origin=[-1,0],scale=3,$fn=12);',
  'rotate_extrude("drawing.data","selected",[-1,0],3,$fn=12);',
  'dxf_rotate_extrude("drawing.data","selected",[-1,0],3,$fn=12);'
])("imports and revolves a legacy DXF profile: %s", async source => {
  const evaluated = await evaluateScad(source);
  expect(evaluated.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => drawing });
  if (mesh?.dimension !== 3) throw new Error("Expected revolved profile");
  // Native OFF exports round coordinates to six significant digits.
  expect(Math.abs(meshVolume(mesh) / 3888.0056696832 - 1)).toBeLessThan(2e-6);
  expect(meshBounds(mesh)).toEqual({ min: [-15,-15,0], max: [15,15,6] });
});

test.each([
  'linear_extrude(file="",height=4)square(2);',
  'linear_extrude(file=undef,height=4)square(2);',
  'linear_extrude(file=17,height=4)square(2);',
  'dxf_linear_extrude(4)square(2);'
])("uses children when no legacy linear extrusion file is supplied: %s", async source => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected child extrusion");
  expect(meshVolume(mesh)).toBeCloseTo(16, 8);
});

test("keeps numeric legacy rotate filenames distinct from modern angle arguments", async () => {
  for (const source of ['dxf_rotate_extrude(90,$fn=12);', 'rotate_extrude(file=90,$fn=12);']) {
    const evaluated = await evaluateScad(source);
    const files: string[] = [];
    await buildGeometry(evaluated.scene, { readFile: async file => { files.push(file); return drawing; } });
    expect(files).toEqual(["90"]);
  }
  const evaluated = await evaluateScad('rotate_extrude(90,$fn=12)translate([1,0])square([4,2]);');
  const mesh = await buildGeometry(evaluated.scene);
  if (mesh?.dimension !== 3) throw new Error("Expected quarter revolution");
  expect(meshVolume(mesh)).toBeCloseTo(36, 8);
});

test("legacy file extrusion preserves resource accounting", async () => {
  const source = 'linear_extrude(file="drawing.data",height=4);';
  await expect(evaluateScad(source, { maxSceneNodes: 1 })).rejects.toThrow("scene node limit");
  const { scene } = await evaluateScad(source);
  await expect(buildGeometry(scene, { readFile: async () => drawing, maxAssetFiles: 0 })).rejects.toThrow("asset file limit");
});

test.each([0, -2])("matches legacy extrusion with nonpositive drawing scale %s", async scale => {
  const linear = await evaluateScad(`linear_extrude(file="drawing.data",layer="selected",height=4,scale=${scale});`);
  const empty = await buildGeometry(linear.scene, { readFile: async () => drawing });
  expect(empty?.dimension === 3 && empty.faces.length === 0).toBe(true);
  const rotated = await evaluateScad(`rotate_extrude(file="drawing.data",layer="selected",origin=[-1,0],scale=${scale},$fn=12);`);
  const mesh = await buildGeometry(rotated.scene, { readFile: async () => drawing });
  if (mesh?.dimension !== 3) throw new Error("Expected revolved profile");
  expect(Math.abs(meshVolume(mesh) / 144.0001060651 - 1)).toBeLessThan(2e-6);
  expect(meshBounds(mesh)).toEqual({ min: [-5,-5,0], max: [5,5,2] });
});

test("uses the first vector scale component for the legacy linear drawing", async () => {
  const { scene } = await evaluateScad('linear_extrude(file="drawing.data",layer="selected",height=4,origin=[1,2],scale=[2,3]);');
  const mesh = await buildGeometry(scene, { readFile: async () => drawing });
  if (mesh?.dimension !== 3) throw new Error("Expected tapered profile");
  expect(Math.abs(meshVolume(mesh) / 405.3337208883736 - 1)).toBeLessThan(2e-6);
  expect(meshBounds(mesh)).toEqual({ min: [-4,-12,0], max: [12,0,4] });
});
