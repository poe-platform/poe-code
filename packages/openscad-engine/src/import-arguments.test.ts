import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshBounds, meshVolume } from "./index.js";

const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="144" height="72" viewBox="0 0 144 72"><g inkscape:groupmode="layer" inkscape:label="selected"><rect id="selected" width="72" height="36"/></g><rect id="other" x="100" width="20" height="36"/></svg>');

test("binds SVG selection, resolution and centering after the legacy import slots", async () => {
  const evaluated = await evaluateScad('linear_extrude(2)import("shape.svg",undef,7,undef,undef,undef,undef,undef,undef,true,144,"selected");');
  expect(evaluated.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => svg });
  if (mesh?.dimension !== 3) throw new Error("Expected selected SVG shape");
  // Recorded OpenSCAD 2026.11-RC1: 72×36 pixels at 144 dpi, centered.
  expect(meshVolume(mesh)).toBeCloseTo(161.29, 5);
  const bounds = meshBounds(mesh);
  for (const [side, expected] of [["min", [-6.35,-3.175,0]], ["max", [6.35,3.175,2]]] as const)
    for (let axis = 0; axis < 3; axis++) expect(bounds[side][axis]).toBeCloseTo(expected[axis]!, 6);
});

test.each([
  'filename="shape.svg",layername="selected"',
  'file=undef,filename="shape.svg",layer=undef,layername="selected"',
  '"shape.svg","selected",7,undef,undef,undef,undef,"ignored.svg","other"',
  'undef,undef,7,undef,undef,undef,undef,"shape.svg","selected"'
])("uses canonical import paths and layers for %s", async argumentsSource => {
  const evaluated = await evaluateScad(`linear_extrude(1)import(${argumentsSource},dpi=144);`, { filename: "/models/main.scad" });
  expect(evaluated.diagnostics).toEqual([]);
  const files: string[] = [];
  const mesh = await buildGeometry(evaluated.scene, { readFile: async file => { files.push(file); return svg; } });
  expect(files).toEqual(["/models/shape.svg"]);
  if (mesh?.dimension !== 3) throw new Error("Expected selected SVG shape");
  expect(meshVolume(mesh)).toBeCloseTo(80.645, 5);
  const exported = await exportCsg(evaluated.scene, { filename: "/models/main.scad" });
  expect(exported).toContain('file = "shape.svg"');
  expect(exported).toContain('layer = "selected"');
  expect(exported).not.toContain("filename =");
  expect(exported).not.toContain("layername =");
});

test.each(["layer", "id"])("converts numeric import %s selectors to strings", async name => {
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="10mm" height="5mm" viewBox="0 0 10 5"><g inkscape:groupmode="layer" inkscape:label="7"><rect id="7" width="2" height="3"/></g><rect id="other" x="5" width="4" height="3"/></svg>');
  const evaluated = await evaluateScad(`linear_extrude(1)import("shape.svg",${name}=7);`);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected selected SVG shape");
  expect(meshVolume(mesh)).toBeCloseTo(6, 8);
});
