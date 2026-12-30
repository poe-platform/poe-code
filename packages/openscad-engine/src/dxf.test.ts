import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { meshBounds, meshVolume } from "./mesh.js";

const encode = (groups: (number | string)[]) => new TextEncoder().encode(groups.join("\n") + "\n");
async function imported(bytes: Uint8Array, options = "") {
  const scene = (await evaluateScad(`linear_extrude(1)import("shape.dxf"${options});`)).scene;
  const mesh = await buildGeometry(scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded drawing");
  return mesh;
}

test("imports connected DXF lines and holes exported by the engine", async () => {
  const region = await buildGeometry((await evaluateScad("difference(){square([10,8]);translate([2,2])square([3,4]);}")).scene);
  if (!region) throw new Error("Expected region");
  const result = await imported(await exportGeometry(region, { format: "dxf" }), ",origin=[1,2],scale=2");
  expect(meshVolume(result)).toBeCloseTo(272, 8);
  expect(meshBounds(result)).toEqual({ min: [-2,-4,0], max: [18,12,1] });
});

test("imports DXF layers and curves using native coordinate precision", async () => {
  const circle = encode([0,"SECTION",2,"ENTITIES",0,"CIRCLE",8,"round",10,2,20,3,40,5,0,"ENDSEC",0,"EOF"]);
  expect(meshVolume(await imported(circle, ',$fn=8,layer="round"'))).toBeCloseTo(70.703125, 8);
  expect(meshVolume(await imported(circle, ',layer="missing"'))).toBe(0);
  const polyline = encode([0,"SECTION",2,"ENTITIES",0,"LWPOLYLINE",90,3,70,1,10,-2,20,0,42,1,10,2,20,0,10,0,20,2,0,"ENDSEC",0,"EOF"]);
  const result = await imported(polyline, ",$fn=8");
  // OpenSCAD treats bulge metadata as straight segments.
  expect(meshVolume(result)).toBeCloseTo(4, 8);
  expect(meshBounds(result)).toEqual({ min: [-2,0,0], max: [2,2,1] });
});

test("accounts for DXF import scale when tessellating and rounds after transformation", async () => {
  const circle = encode([0,"SECTION",2,"ENTITIES",0,"CIRCLE",10,2,20,3,40,1,0,"ENDSEC",0,"EOF"]);
  const mesh = await imported(circle, ",scale=10");
  expect(meshVolume(mesh)).toBeCloseTo(311.8665,2);
  expect(meshBounds(mesh)).toEqual({min:[10,20.0546875,0],max:[30,39.9453125,1]});
  for (const scale of [0,-2]) expect(meshVolume(await imported(circle, `,scale=${scale},$fn=8`))).toBeCloseTo(2.828125,8);
});

test("imports DXF blocks with base points, instance transforms and recursive-reference bounds", async () => {
  const block = [0,"SECTION",2,"BLOCKS",0,"BLOCK",2,"box",10,1,20,2,0,"LWPOLYLINE",70,1,10,1,20,2,10,3,20,2,10,3,20,3,10,1,20,3,0,"ENDBLK",0,"ENDSEC"];
  const result = await imported(encode([...block,0,"SECTION",2,"ENTITIES",0,"INSERT",2,"box",10,5,20,6,41,2,42,3,50,90,0,"ENDSEC",0,"EOF"]));
  expect(meshVolume(result)).toBeCloseTo(12, 8);
  expect(meshBounds(result)).toEqual({ min: [2,6,0], max: [5,10,1] });
  const recursive = encode([0,"SECTION",2,"BLOCKS",0,"BLOCK",2,"loop",0,"INSERT",2,"loop",0,"ENDBLK",0,"ENDSEC",0,"SECTION",2,"ENTITIES",0,"INSERT",2,"loop",0,"ENDSEC",0,"EOF"]);
  await expect(imported(recursive)).rejects.toThrow("Recursive DXF");
});

test("joins DXF chains in either direction and closes open outlines", async () => {
  const lines = encode([0,"SECTION",2,"ENTITIES",0,"LINE",10,10,20,5,11,0,21,5,
    0,"LINE",10,10,20,0,11,0,21,0,0,"LINE",10,10,20,0,11,10,21,5,0,"ENDSEC",0,"EOF"]);
  expect(meshVolume(await imported(lines))).toBeCloseTo(50, 8);
});

test("bounds DXF curve allocation and rejects malformed pairs", async () => {
  const circle = encode([0,"SECTION",2,"ENTITIES",0,"CIRCLE",40,5,0,"ENDSEC",0,"EOF"]);
  const scene = (await evaluateScad('import("shape.dxf",$fn=1000000);')).scene;
  await expect(buildGeometry(scene, { maxVertices: 1000, readFile: async () => circle })).rejects.toThrow("vertex limit");
  await expect(imported(new TextEncoder().encode("0\nSECTION\nnot-a-code\nvalue\n"))).rejects.toThrow("DXF group");
});

test("ignores invalid DXF entities while retaining the valid drawing", async () => {
  const drawing = encode([0,"SECTION",2,"ENTITIES",0,"LWPOLYLINE",70,1,10,0,20,0,10,10,20,0,10,0,20,10,
    0,"LINE",10,"nan",20,0,11,10,21,10,0,"ELLIPSE",10,5,20,5,11,0,21,0,40,0.5,0,"ENDSEC",0,"EOF"]);
  expect(meshVolume(await imported(drawing))).toBeCloseTo(50,8);
});
