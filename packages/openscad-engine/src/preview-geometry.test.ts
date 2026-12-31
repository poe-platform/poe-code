import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";

async function preview(source: string) { return buildGeometry((await evaluateScad(source)).scene, {preview:true}); }

test("keeps background geometry out of the solid and retains its transformed preview", async () => {
  const model = await preview('difference(){cube(2);translate([5,0,0])%cube(3);}');
  expect(model?.dimension).toBe(3);
  if (model?.dimension !== 3) throw new Error('Expected solid');
  expect(meshVolume(model)).toBeCloseTo(8,12);
  const background = model.preview?.backgrounds[0];
  expect(background?.dimension).toBe(3);
  if (background?.dimension !== 3) throw new Error('Expected background');
  expect(meshBounds(background)).toEqual({min:[5,0,0],max:[8,3,3]});
  expect(meshVolume(background)).toBeCloseTo(27,12);
});

test("retains a highlighted subtraction operand independently of the resulting cut", async () => {
  const model = await preview('difference(){cube(3);#cube(2);}');
  if (model?.dimension !== 3) throw new Error('Expected solid');
  expect(meshVolume(model)).toBeCloseTo(19,12);
  const highlight = model.preview?.highlights[0];
  if (highlight?.dimension !== 3) throw new Error('Expected highlight');
  expect(meshVolume(highlight)).toBeCloseTo(8,12);
});

test("retains background-only previews and combined modifiers", async () => {
  const model = await preview('%#cube(2);');
  if (model?.dimension !== 3) throw new Error('Expected solid');
  expect(model.faces).toEqual([]);
  expect(model.preview?.backgrounds).toHaveLength(1);
  expect(model.preview?.highlights).toHaveLength(1);
  expect(model.preview?.highlights[0]).toBe(model.preview?.backgrounds[0]);
});

test.each(['linear_extrude(5)#square(2);','render()#cube(2);','hull()#cube(2);'])("does not leak modifiers through evaluated geometry operations: %s", async source => {
  expect((await preview(source))?.preview).toEqual({backgrounds:[],highlights:[]});
});

test("preserves outer modifier layers around an extrusion", async () => {
  const model = await preview('#linear_extrude(5)square(2);');
  expect(model?.preview?.highlights).toHaveLength(1);
});

test("loads background assets only for previews and shares the asset budget", async () => {
  const scene=(await evaluateScad('import("cube.off");%import("cube.off");',{filename:'/main.scad'})).scene;
  const cube=new TextEncoder().encode('OFF\n4 4 0\n0 0 0\n2 0 0\n0 2 0\n0 0 2\n3 0 2 1\n3 0 1 3\n3 0 3 2\n3 1 2 3\n');
  let reads=0;
  const model=await buildGeometry(scene,{preview:true,readFile:async()=>{reads++;return cube;},maxAssetBytes:cube.length});
  expect(reads).toBe(1);
  expect(model?.preview?.backgrounds).toHaveLength(1);
  await expect(buildGeometry((await evaluateScad('%import("missing.off");')).scene)).resolves.toBeUndefined();
});

test("honors root and disabled modifiers when selecting preview layers", async () => {
  const model=await preview('%cube(5);!#cube(2);*%cube(4);');
  expect(model?.preview?.backgrounds).toHaveLength(0);
  expect(model?.preview?.highlights).toHaveLength(1);
});

test("preserves nested highlights and backgrounds without duplicating inherited highlights", async () => {
  const model=await preview('#union(){#cube(2);translate([4,0,0])%cube(2);}');
  expect(model?.preview?.highlights).toHaveLength(2);
  expect(model?.preview?.backgrounds).toHaveLength(1);
  expect(model?.preview?.highlights[1]).toBe(model?.preview?.backgrounds[0]);
});

test("shares geometry limits across preview layers and validates mode", async () => {
  const scene=(await evaluateScad('cube();%sphere($fn=32);')).scene;
  await expect(buildGeometry(scene,{maxVertices:100})).resolves.toBeDefined();
  await expect(buildGeometry(scene,{preview:true,maxVertices:100})).rejects.toThrow('vertex limit');
  await expect(buildGeometry(scene,{preview:1 as unknown as boolean})).rejects.toThrow('preview must be a boolean');
  const reason=new Error('stop background');
  await expect(buildGeometry(scene,{preview:true,signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});

test("keeps background-only planar previews classified as 2D",async()=>{
  const model=await preview('%square(2);');
  expect(model?.dimension).toBe(2);
  if(model?.dimension!==2)throw new Error('Expected region');
  expect(model.contours).toEqual([]);
  expect(model.preview?.backgrounds[0]?.dimension).toBe(3);
});

test("preview slabs and layers do not change model exports",async()=>{
  const {exportGeometry}=await import('./export.js');
  for(const [source,format]of [['difference(){square(5);#square(2);}%circle(8);','svg'],['difference(){cube(5);#cube(2);}%sphere(8);','stl']] as const){
    const scene=(await evaluateScad(source)).scene;
    const solid=(await buildGeometry(scene))!,display=(await buildGeometry(scene,{preview:true}))!;
    expect(await exportGeometry(display,{format})).toEqual(await exportGeometry(solid,{format}));
  }
});

test("reports an imported asset diagnostic once when the node is also highlighted",async()=>{
  const scene=(await evaluateScad('#import("bad.xyz");cube();')).scene,diagnostics:string[]=[];
  await buildGeometry(scene,{preview:true,onDiagnostic:d=>diagnostics.push(d.message)});
  expect(diagnostics.filter(d=>d.includes('Unsupported file format'))).toHaveLength(1);
});
