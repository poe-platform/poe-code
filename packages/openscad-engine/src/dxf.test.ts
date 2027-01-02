import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { exportGeometry } from "./export.js";
import { meshBounds, meshVolume } from "./mesh.js";
import type { Vec2 } from "./mesh.js";
import { importDxf } from "./dxf.js";
import { GeometryBudget } from "./geometry-budget.js";
import { regionArea } from "./regions.js";

const encode = (groups: (number | string)[]) => new TextEncoder().encode(groups.join("\n") + "\n");
const rectangle = (x: number, y: number, width = 4, height = 2): Vec2[] => [[x,y],[x+width,y],[x+width,y+height],[x,y+height]];
const drawing = (contours: Vec2[][]) => encode([0,"SECTION",2,"ENTITIES", ...contours.flatMap(points =>
  [0,"LWPOLYLINE",90,points.length,70,1,...points.flatMap(([x,y]) => [10,x,20,y])]),0,"ENDSEC",0,"EOF"]);

class CountingBudget extends GeometryBudget {
  charged = 0;
  override step(cost = 1): boolean { this.charged += cost; return super.step(cost); }
}

function normalize(contours: Vec2[][], budget = new GeometryBudget({})) {
  const generator = importDxf({ filename: "shape.dxf", bytes: drawing(contours) }, {}, budget);
  let result = generator.next(), yields = 0;
  while (!result.done) { yields++; result = generator.next(); }
  return { region: result.value, yields };
}

test.each(["horizontal", "vertical", "grid"])("bounds DXF normalization work for separated rectangles: %s", layout => {
  let previous = 0;
  for (const count of [16,32,64,128,256]) {
    const contours = Array.from({ length: count }, (_, i) => rectangle(
      layout === "vertical" ? 0 : 6 * (layout === "grid" ? i % 8 : i),
      layout === "horizontal" ? 0 : 6 * (layout === "grid" ? Math.floor(i / 8) : i)));
    // Input order and winding must not determine spatial grouping.
    contours.reverse();
    for (let i = 0; i < count; i += 2) contours[i]!.reverse();
    const budget = new CountingBudget({});
    const { region, yields } = normalize(contours, budget);
    expect(region.contours).toHaveLength(count);
    expect(region.contours.every(contour => contour.length === 4 && regionArea(contour) === 8)).toBe(true);
    if (count >= 64) expect(yields).toBeGreaterThan(0);
    expect(budget.charged).toBeLessThan(500 * count);
    if (previous) expect(budget.charged / previous).toBeLessThan(2.5);
    previous = budget.charged;
  }
});

test.each([false, true])("keeps nested DXF holes and islands together with reversed winding=%s", reversed => {
  const contours = [0,30].flatMap(x => [rectangle(x,0,20,20), rectangle(x+2,2,16,16), rectangle(x+4,4,12,12)]);
  if (reversed) for (const contour of contours) contour.reverse();
  const { region } = normalize(contours);
  expect(region.contours.map(regionArea).sort((a,b) => a-b)).toEqual([-256,-256,144,144,400,400]);
});

test.each([
  { name: "shared edge", paths: [rectangle(0,0), rectangle(4,0)], areas: [16] },
  { name: "shared corner", paths: [rectangle(0,0), rectangle(4,2)], areas: [8,8] },
  { name: "overlap", paths: [rectangle(0,0), rectangle(2,0)], areas: [4,4] },
  { name: "duplicate", paths: [rectangle(0,0), rectangle(0,0)], areas: [] },
  { name: "self-intersection", paths: [[[0,0],[4,2],[0,2],[4,0]] as Vec2[]], areas: [2,2] },
])("preserves even-odd DXF normalization for $name", ({ paths, areas }) => {
  paths[0]!.reverse();
  // An independent path must not change the interacting group's fill rule.
  const { region } = normalize([...paths, rectangle(20,0)]);
  expect(region.contours.map(regionArea).sort((a,b) => a-b)).toEqual([...areas,8].sort((a,b) => a-b));
});

test("keeps operation limits and cancellation active during DXF normalization", () => {
  const contours = Array.from({ length: 64 }, (_, i) => rectangle(i*6,0));
  const budget = new CountingBudget({});
  normalize(contours, budget);
  expect(() => normalize(contours, new GeometryBudget({ maxOperations: budget.charged - 1 }))).toThrow("operation limit");
  const controller = new AbortController();
  const generator = importDxf({ filename: "shape.dxf", bytes: drawing(contours) }, {}, new GeometryBudget({ signal: controller.signal }));
  expect(generator.next().done).toBe(false);
  controller.abort(new Error("stop DXF import"));
  expect(() => generator.next()).toThrow("stop DXF import");
});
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

test("binds positional import layer before convexity", async () => {
  const bytes = encode([0,"SECTION",2,"ENTITIES",
    ...([["selected",0],["other",20]] as const).flatMap(([layer,x]) =>
      [0,"LWPOLYLINE",8,layer,90,4,70,1,...rectangle(x,0).flatMap(([x,y]) => [10,x,20,y])]),
    0,"ENDSEC",0,"EOF"]);
  const evaluated = await evaluateScad('linear_extrude(3)import("shape.dxf","selected",7,[1,2],2);');
  expect(evaluated.diagnostics).toEqual([]);
  expect(evaluated.scene[0]!.children[0]!.parameters).toMatchObject({ layer: "selected", convexity: 7 });
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded selected layer");
  // OpenSCAD 2026.11-RC1: selected 4×2 rectangle, doubled and extruded by 3.
  expect(meshVolume(mesh)).toBeCloseTo(96, 8);
  expect(meshBounds(mesh)).toEqual({ min: [-2,-4,0], max: [6,0,3] });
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

test("normalizes separate DXF block instances after layer, origin, scale and center transforms", async () => {
  const block = [0,"SECTION",2,"BLOCKS",0,"BLOCK",2,"box",10,1,20,2,
    0,"LWPOLYLINE",70,1,10,1,20,2,10,3,20,2,10,3,20,3,10,1,20,3,0,"ENDBLK",0,"ENDSEC"];
  const bytes = encode([...block,0,"SECTION",2,"ENTITIES",
    ...[5,25].flatMap(x => [0,"INSERT",2,"box",8,"selected",10,x,20,6,41,2,42,3,50,90]),
    0,"CIRCLE",8,"other",10,100,20,100,40,10,0,"ENDSEC",0,"EOF"]);
  const options = ',layer="selected",origin=[1,2],scale=2';
  const result = await imported(bytes, options);
  expect(meshVolume(result)).toBeCloseTo(96,8);
  expect(meshBounds(result)).toEqual({ min: [2,8,0], max: [48,16,1] });
  expect(meshBounds(await imported(bytes, options + ",center=true"))).toEqual({ min: [-23,-4,0], max: [23,4,1] });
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
