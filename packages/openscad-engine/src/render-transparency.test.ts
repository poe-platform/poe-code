import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, renderImage, type Mesh } from "./index.js";

test.each(["orthographic", "perspective"] as const)("composites translucent solids independently of face order: %s", async projection => {
  const mesh = await buildGeometry((await evaluateScad("color([1,0,0,.3]) cube(10,center=true);")).scene);
  if (mesh?.dimension !== 3) throw new Error("Expected mesh");
  const options = { width: 32, height: 32, lighting: false, background: [0, 0, 0, 0] as [number, number, number, number], camera: { eye: [20, -30, 20] as [number, number, number], target: [0, 0, 0] as [number, number, number], projection } };
  const a = await renderImage(mesh, options), b = await renderImage({ ...mesh, faces: [...mesh.faces].reverse() }, options);
  expect(a.pixels).toEqual(b.pixels);
  // A ray through a closed cube crosses two 30% opaque surfaces.
  expect([...a.pixels.slice((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4)]).toEqual([255, 0, 0, 130]);
});

function layers(alphas: number[]): Mesh {
  return { dimension: 3, vertices: alphas.flatMap((_, z) => [[-2,-2,z], [2,-2,z], [2,2,z], [-2,2,z]] as [number,number,number][]), faces: alphas.map((alpha, i) => ({ vertices: [0,1,2,3].map(n => n + i * 4), color: [i === 0 ? 1 : 0, 0, i === 0 ? 0 : 1, alpha] })) };
}
const options = { width: 20, height: 20, lighting: false, background: [0,0,0,0] as [number,number,number,number], camera: { eye: [0,0,10] as [number,number,number], target: [0,0,0] as [number,number,number], up: [0,1,0] as [number,number,number], height: 5 } };
test.each([
  { alphas: [.5,.5], pixel: [85,0,170,191] },
  { alphas: [1,.5], pixel: [128,0,128,255] },
  { alphas: [.5,1], pixel: [0,0,255,255] },
  { alphas: [.5,0], pixel: [255,0,0,128] },
])("resolves colored layers and opaque occlusion: $alphas", async ({alphas,pixel}) => {
  const mesh = layers(alphas);
  for (const faces of [mesh.faces, [...mesh.faces].reverse()]) {
    const image = await renderImage({...mesh,faces}, options);
    expect([...image.pixels.slice((10*20+10)*4,(10*20+10)*4+4)]).toEqual(pixel);
  }
});

test("does not blend shared triangle edges twice", async () => {
  const mesh = layers([.5]), image = await renderImage(mesh,options);
  expect(new Set(Array.from(image.pixels).filter((_,i)=>i%4===3))).toEqual(new Set([0,128]));
});

test("orders crossing translucent surfaces at each pixel", async () => {
  const mesh = layers([.5,.5]);
  for (let i = 0; i < 4; i++) mesh.vertices[i]![2] = mesh.vertices[i]![0];
  for (let i = 4; i < 8; i++) mesh.vertices[i]![2] = -mesh.vertices[i]![0];
  const a = await renderImage(mesh,options), b = await renderImage({...mesh,faces:[...mesh.faces].reverse()},options);
  expect(a.pixels).toEqual(b.pixels);
  expect([...a.pixels.slice((10*20+5)*4,(10*20+5)*4+4)]).toEqual([85,0,170,191]);
  expect([...a.pixels.slice((10*20+14)*4,(10*20+14)*4+4)]).toEqual([170,0,85,191]);
});

test("charges retained transparency samples to the allocation budget", async () => {
  await expect(renderImage(layers([.5,.5]), {...options,maxVertices:100})).rejects.toThrow("vertex limit");
});
