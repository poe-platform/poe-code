import fixture from "./contour.native.json" with { type: "json" };
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { expect, test } from "vitest";
import { renderImage, type RenderOptions } from "./render.js";
import { exportHtml } from "./html.js";
import type { Region } from "./mesh.js";

const region: Region = { dimension: 2, contours: [
  [[-3,-3],[3,-3],[3,3],[-3,3]],
  [[-1,-1],[-1,1],[1,1],[1,-1]],
] };
const options: RenderOptions = { width: 16, height: 16, color: [0,1,0,1], background: [0,0,0,0], contourColor: [1,0,0,1],
  camera: { eye: [0,0,10], target: [0,0,0], up: [0,1,0], height: 8 } };

test("renders outer and hole contours without triangulation diagonals", async () => {
  const image = await renderImage(region, options);
  const pixel = (x: number, y: number) => [...image.pixels.slice((y*16+x)*4,(y*16+x)*4+4)];
  expect(pixel(1,8)).toEqual([255,0,0,255]);
  expect(pixel(5,8)).toEqual([255,0,0,255]);
  expect(pixel(3,3)).toEqual([0,255,0,255]);
  expect(pixel(8,8)).toEqual([0,0,0,0]);
  expect(pixel(0,0)).toEqual([0,0,0,0]);
});

test("packs only region boundary segments into the offline viewer", async () => {
  const html = await exportHtml(region, options);
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker)+marker.length;
  const data = JSON.parse(html.slice(start,html.indexOf('</script>', start)));
  expect(data.lineVertices).toBe(16);
  const compressed = data.vertices.map((chunk: string) => Uint8Array.from(atob(chunk), c => c.charCodeAt(0)));
  const buffer = await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const view = new DataView(buffer);
  for (let offset = buffer.byteLength - 16*40; offset < buffer.byteLength; offset += 40)
    expect([24,28,32,36].map(i => view.getFloat32(offset+i,true))).toEqual([1,0,0,1]);
});

test.each([renderImage,exportHtml])("validates contour color before rendering", async render => {
  await expect(render(region,{contourColor:[NaN,0,0,1]})).rejects.toThrow('contourColor must be finite RGBA');
});

test("bounds projected contour work even for enormous offscreen segments", async () => {
  const image = await renderImage({dimension:2,contours:[[[-1e9,-1],[1e9,-1],[1e9,1],[-1e9,1]]]}, {...options,maxOperations:2000});
  expect(image.pixels.length).toBe(1024);
});

test("clips contour segments at the camera plane and ignores hidden regions", async () => {
  const camera = {eye:[0,0,-10] as [number,number,number],target:[0,0,-20] as [number,number,number],up:[0,1,0] as [number,number,number],height:8,projection:'perspective' as const};
  const image = await renderImage(region,{...options,camera});
  expect(image.pixels.every(value=>value===0)).toBe(true);
  const crossing = await renderImage(region,{...options,camera:{eye:[0,-2,1],target:[0,2,0],projection:'perspective'},maxOperations:3000});
  expect(crossing.pixels.some((value,i)=>i%4===3&&value===255)).toBe(true);
});

test("applies translucent contour coverage once where edges meet", async () => {
  const image = await renderImage(region,{...options,color:[0,0,0,0],contourColor:[1,0,0,0.5]});
  expect(new Set(Array.from(image.pixels).filter((_,i)=>i%4===3))).toEqual(new Set([0,128]));
  await expect(renderImage(region,{...options,maxOperations:16*16})).rejects.toThrow('operation limit');
  const reason = new Error('cancel contours');
  await expect(exportHtml(region,{...options,signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});



test("matches recorded native planar boundary samples", async () => {
  const geometry = await buildGeometry((await evaluateScad(fixture.source)).scene);
  const image = await renderImage(geometry!, {...options,width:40,height:40,color:[0,191/255,153/255,1],background:[1,1,229/255,1]});
  for (const {x,y,rgba} of fixture.samples)
    expect([...image.pixels.slice((y*40+x)*4,(y*40+x)*4+4)],`${x},${y}`).toEqual(rgba);
});
