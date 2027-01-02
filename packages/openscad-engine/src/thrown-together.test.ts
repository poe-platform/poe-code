import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds } from "./mesh.js";
import { renderImage } from "./render.js";
import { exportHtml } from "./html.js";

async function preview(source: string) {
  return buildGeometry((await evaluateScad(source)).scene, { preview: "throwntogether" });
}

test("retains full positive and negative operands without evaluating a solid", async () => {
  const model = await preview("difference(){cube(6,center=true);translate([2,0,0])cube(6,center=true);}");
  expect(model?.dimension).toBe(3);
  expect(model).not.toHaveProperty("vertices");
  expect(model?.preview.thrownTogether).toBe(true);
  expect(meshBounds(model!.preview.mesh)).toEqual({ min: [-3,-3,-3], max: [5,3,3] });
  expect(model!.preview.mesh.faces.filter(face => face.cut)).toHaveLength(6);
  expect(model!.preview.mesh.faces.filter(face => !face.cut)).toHaveLength(6);
});

test.each([
  ["difference(){cube(6);translate([12,0,0])cube(6);}", 6, 0],
  ["intersection(){cube(6);translate([12,0,0])cube(6);}", 0, 0],
  ["difference(){cube(0);cube(6);}", 0, 0],
  ["difference(){union(){}cube(6);}", 0, 0],
  ["difference(){cube(6);cube(6);}", 12, 6],
  ["intersection(){cube(6);translate([2,0,0])cube(6);}", 12, 0],
  ["difference(){cube(6);difference(){cube(4);translate([12,0,0])cube(2);}}", 12, 6],
  ["difference(){cube(6);difference(){cube(4);cube(2);}}", 18, 6],
  ["intersection(){cube(6);difference(){cube(4);cube(2);}}", 18, 6],
] as const)("normalizes preview products and removes disjoint operands: %s", async (source, faces, cuts) => {
  const model = await preview(source);
  expect(model!.preview.mesh.faces).toHaveLength(faces);
  expect(model!.preview.mesh.faces.filter(face => face.cut)).toHaveLength(cuts);
});

test("preserves colors and evaluates render blocks before collecting operands", async () => {
  const colored = await preview('difference(){color("red")cube(6);color("blue")cube(4);}');
  expect(colored!.preview.mesh.faces.filter(face => face.cut).every(face => face.color?.join() === "0,0,1,1")).toBe(true);
  const source = 'render()difference(){cube(6);translate([2,0,0])cube(6);}';
  const scene = (await evaluateScad(source)).scene;
  const solid = await buildGeometry(scene), model = await buildGeometry(scene, { preview: "throwntogether" });
  if (solid?.dimension !== 3) throw new Error("Expected solid");
  expect(model!.preview.mesh.vertices).toEqual(solid.vertices);
  expect(model!.preview.mesh.faces).toEqual(solid.faces);
});

test("extrudes planar operands before applying outer transforms", async () => {
  const model = await preview("rotate([90,0,0])difference(){square(6);translate([2,0])square(6);}");
  expect(model?.dimension).toBe(2);
  expect(meshBounds(model!.preview.mesh)).toEqual({ min: [0,-0.5,0], max: [8,0.5,6] });
  expect(model!.preview.mesh.faces.some(face => face.cut)).toBe(true);
});

test("retains modifiers, root selection and transformed backgrounds", async () => {
  const model = await preview("%cube(20);!difference(){#cube(6);translate([3,0,0])%cube(2);*cube(3);}");
  expect(model!.preview.mesh.faces).toHaveLength(0);
  expect(model!.preview.highlights).toHaveLength(1);
  expect(model!.preview.backgrounds).toHaveLength(1);
  const background = model!.preview.backgrounds[0]!;
  if (background.dimension !== 3) throw new Error("Expected display mesh");
  expect(meshBounds(background)).toEqual({ min: [3,0,0], max: [5,2,2] });
});

test("renders incorrect face winding in magenta in PNG and embeds the same mode in HTML", async () => {
  const model = await preview("polyhedron(points=[[-4,-4,0],[4,-4,0],[0,4,0]],faces=[[0,1,2]]);");
  const camera = { eye: [0,0,10] as [number,number,number], target: [0,0,0] as [number,number,number], up: [0,1,0] as [number,number,number], height: 10 };
  const rendered = await renderImage(model!, { width: 32, height: 32, camera });
  expect([...rendered.pixels.slice(4 * (16 * 32 + 16), 4 * (16 * 32 + 17))]).toEqual([255,0,255,255]);
  const html = await exportHtml(model!, { camera });
  expect(html).toContain('"thrownTogether":true');
  expect(html).toContain("gl_FrontFacing");
});

test("bounds preview normalization and preserves cancellation reasons", async () => {
  const scene = (await evaluateScad("intersection_for(i=[0:12])union(){cube(6);translate([i/10,0,0])cube(6);}")).scene;
  await expect(buildGeometry(scene, { preview: "throwntogether", maxOperations: 3000 })).rejects.toThrow("operation limit");
  await expect(buildGeometry(scene, { preview: "throwntogether", maxVertices: 10 })).rejects.toThrow("vertex limit");
  const reason = new Error("cancel debug preview");
  await expect(buildGeometry(scene, { preview: "throwntogether", signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});


test("does not repeat geometry diagnostics for highlighted operands", async () => {
  const scene = (await evaluateScad('#cube("bad");')).scene, diagnostics: string[] = [];
  await buildGeometry(scene, { preview: "throwntogether", onDiagnostic: diagnostic => diagnostics.push(diagnostic.message) });
  expect(diagnostics).toHaveLength(1);
});

test("normalizes long flat operand lists without recursive product traversal", async () => {
  const model = await preview("for(i=[0:1023])translate([i*2,0,0])cube();");
  expect(model!.preview.mesh.faces).toHaveLength(1024 * 6);
});

test.each([
  ["difference(){#cube(6);cube(4);}", 0, 12],
  ["difference(){cube(6);#cube(4);}", 6, 6],
  ["intersection(){#cube(6);cube(4);}", 6, 6],
  ["union(){#cube(6);cube(4);}", 6, 6],
  ["difference(){intersection(){#cube(6);cube(7);}cube(4);}", 12, 6],
] as const)("draws highlighted operands without an opaque copy beneath them: %s", async (source, main, highlighted) => {
  const model = await preview(source);
  expect(model!.preview.mesh.faces).toHaveLength(main);
  expect(model!.preview.highlights.reduce((count, layer) => count + (layer.dimension === 3 ? layer.faces.length : 0), 0)).toBe(highlighted);
});
