import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume, type Diagnostic } from "./index.js";

// Native OpenSCAD 2026.11-RC1 retains a raw open PolySet, but rejects it
// during conversion to a Boolean solid. These are recorded native outcomes.
const open = "polyhedron(points=[[0,0,0],[10,0,0],[0,10,0],[0,0,10]],faces=[[0,1,2],[0,3,1],[0,2,3]]);";

test.each([
  { source: `union(){${open}translate([20,0,0])cube(1);}`, volume:1, bounds:{min:[20,0,0],max:[21,1,1]} },
  { source: `difference(){cube(20);${open}}`, volume:8000, bounds:{min:[0,0,0],max:[20,20,20]} },
  { source: `intersection(){cube(20);${open}}`, volume:0, bounds:undefined },
  { source: `difference(){${open}cube(20);}`, volume:0, bounds:undefined }
])("rejects an open Boolean operand while retaining valid geometry: $source",async({source,volume,bounds})=>{
  const diagnostics: Diagnostic[]=[];
  const mesh=await buildGeometry((await evaluateScad(source)).scene,{onDiagnostic:d=>diagnostics.push(d)});
  if(mesh?.dimension!==3)throw new Error("Expected a mesh");
  expect(meshVolume(mesh)).toBeCloseTo(volume,8);
  if(bounds)expect(meshBounds(mesh)).toEqual(bounds);else expect(mesh.faces).toEqual([]);
  expect(diagnostics.some(d=>d.severity==="error"&&d.message.includes("not closed"))).toBe(true);
});

test.each([open,`render(){${open}}`,`union(){${open}cube(0);}`])("retains standalone open surfaces: %s",async source=>{
  const diagnostics: Diagnostic[]=[];
  const mesh=await buildGeometry((await evaluateScad(source)).scene,{onDiagnostic:d=>diagnostics.push(d)});
  if(mesh?.dimension!==3)throw new Error("Expected a mesh");
  expect(mesh.faces).toHaveLength(3);expect(diagnostics).toEqual([]);
});

test.each([3, 5, 6, 7])("rejects every open operand in a union of %s surfaces", async count => {
  const diagnostics: Diagnostic[] = [];
  const mesh = await buildGeometry((await evaluateScad(`union(){${open.repeat(count)}}`)).scene, { onDiagnostic: d => diagnostics.push(d) });
  if (mesh?.dimension !== 3) throw new Error("Expected a mesh");
  expect(mesh.faces).toEqual([]);
  expect(diagnostics.filter(d => d.message.includes("not closed"))).toHaveLength(count);
});

test.each([
  `union(){${open}cube(0);cube(0);}`,
  `union(){union(){${open}${open}}${open}}`
])("retains a single surface after evaluating empty child groups: %s", async source => {
  const mesh = await buildGeometry((await evaluateScad(source)).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected a mesh");
  expect(mesh.faces).toHaveLength(3);
});

test("hulls the referenced points of an open surface",async()=>{
  const mesh=await buildGeometry((await evaluateScad(`hull(){${open}}`)).scene);
  if(mesh?.dimension!==3)throw new Error("Expected a mesh");
  expect(meshVolume(mesh)).toBeCloseTo(1000/6,8);
});

test("locates an invalid operand after a valid sibling",async()=>{
  const diagnostics: Diagnostic[]=[];
  await buildGeometry((await evaluateScad(`cube(1);\n${open}`,{filename:"/parts.scad"})).scene,{onDiagnostic:d=>diagnostics.push(d)});
  const error=diagnostics.find(d=>d.message.includes("not closed"));
  expect(error?.location.file).toBe("/parts.scad");expect(error?.location.line).toBe(2);
});

test("validates closed Boolean operands within the existing operation budget",async()=>{
  const source="union(){polyhedron(points=[[0,0,0],[10,0,0],[0,10,0],[0,0,10]],faces=[[0,1,2],[0,3,1],[0,2,3],[1,3,2]]);translate([20,0,0])cube(1);}";
  const mesh=await buildGeometry((await evaluateScad(source)).scene,{maxOperations:240});
  if(mesh?.dimension!==3)throw new Error("Expected a mesh");
  expect(meshVolume(mesh)).toBeCloseTo(1+1000/6,8);
});

test("keeps closed extruded text within its original operation budget",async()=>{
  const source='union(){linear_extrude(2)union(){text("A");translate([0,-8])text("B");}translate([100,0,0])cube(1);}';
  const mesh=await buildGeometry((await evaluateScad(source)).scene,{maxOperations:60000});
  if(mesh?.dimension!==3)throw new Error("Expected a mesh");
  expect(meshVolume(mesh)).toBeGreaterThan(100);
});
