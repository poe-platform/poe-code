import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { renderImage, type RenderOptions } from "./render.js";
import { exportHtml } from "./html.js";
import type { Geometry } from "./mesh.js";

async function cube(preview = false) { return (await buildGeometry((await evaluateScad("cube(2,center=true);")).scene, { preview }))!; }
function model(html: string) {
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  return JSON.parse(html.slice(start, html.indexOf("</script>", start)));
}
const options: RenderOptions = { width: 40, height: 40, lighting: false, color: [0,0,1,1], background: [0,0,0,0], camera: { eye: [0,0,10], target: [0,0,0], up: [0,1,0], height: 4 } };

test("renders visible triangle edges without showing hidden back faces", async () => {
  const image = await renderImage(await cube(), { ...options, edges: true });
  const pixel = (x: number, y: number) => [...image.pixels.slice((y*40+x)*4,(y*40+x)*4+4)];
  expect(pixel(19,20)).toEqual([128,128,255,255]);
  expect(pixel(15,20)).toEqual([0,0,255,255]);
  expect(pixel(0,0)).toEqual([0,0,0,0]);
});

test("preview edges omit coplanar triangulation diagonals", async () => {
  const geometry = await cube(true), image = await renderImage(geometry, { ...options, edges: true });
  expect([...image.pixels.slice((20*40+20)*4,(20*40+20)*4+4)]).toEqual([0,0,255,255]);
  expect(image.pixels.some((value,index)=>index%4===0&&value===128)).toBe(true);
  expect(model(await exportHtml(geometry,{edges:true})).lineVertices).toBe(24);
  expect(model(await exportHtml(await cube(),{edges:true})).lineVertices).toBe(36);
});

test("edges are optional and rendered planar models retain only their contours", async () => {
  expect(model(await exportHtml(await cube())).lineVertices).toBe(0);
  const geometry = (await buildGeometry((await evaluateScad("square(2);")).scene))!;
  expect(model(await exportHtml(geometry,{edges:true,contourColor:[1,0,0,1]})).lineVertices).toBe(8);
  expect(await renderImage(geometry,{...options,edges:true})).toEqual(await renderImage(geometry,options));
});

test.each([renderImage,exportHtml])("validates edge selection and bounds its work", async render => {
  const geometry = await cube();
  await expect(render(geometry,{edges:"yes" as unknown as boolean})).rejects.toThrow("edges must be a boolean");
  await render(geometry,{...options,maxVertices:0});
  await expect(render(geometry,{...options,edges:true,maxVertices:0})).rejects.toThrow("vertex limit");
  const reason = new Error("cancel edge rendering");
  await expect(render(geometry,{edges:true,signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});

test("does not expose edges from geometry hidden behind a closer object", async () => {
  const front = await cube(true), rear = await cube(true);
  if (rear.dimension !== 3) throw new Error("Expected solid");
  rear.vertices = rear.vertices.map(([x,y,z])=>[x/2,y/2,z-5]);
  const combined: Geometry = { ...front, preview: { backgrounds: [rear], highlights: [] } };
  const a = await renderImage(front,{...options,edges:true}), b = await renderImage(combined,{...options,edges:true});
  expect(b.pixels).toEqual(a.pixels);
});

test("preview Boolean cuts do not expose coplanar partition seams", async () => {
  const geometry = (await buildGeometry((await evaluateScad("difference(){cube(10,center=true);cylinder(h=12,r=3,center=true,$fn=12);}")).scene,{preview:true}))!;
  const data = model(await exportHtml(geometry,{edges:true}));
  const compressed = data.vertices.map((chunk: string)=>Uint8Array.from(atob(chunk),c=>c.charCodeAt(0)));
  const buffer = await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), view = new DataView(buffer);
  for (let offset = buffer.byteLength-data.lineVertices*40; offset < buffer.byteLength; offset += 80) {
    const middle = [0,4,8].map(i=>(view.getFloat32(offset+i,true)+view.getFloat32(offset+40+i,true))/2);
    // Every real edge is on an outer cube face or on the wall of the bore.
    expect(Math.abs(Math.abs(middle[0]!)-5)<1e-6 || Math.abs(Math.abs(middle[1]!)-5)<1e-6 || Math.hypot(middle[0]!,middle[1]!)<=3.000001, String(middle)).toBe(true);
  }
});

// Native --view=edges shades inside the visible faces; it does not expand the silhouette.
test.each([false,true])("mesh edges stay inside surface coverage in preview=%s", async preview => {
  const geometry = await cube(preview);
  const style: RenderOptions = { ...options, width: 64, height: 48, camera: { eye: [4,-6,4], target: [0,0,0], up: [0,0,1], height: 4 } };
  const plain = await renderImage(geometry,style), edged = await renderImage(geometry,{...style,edges:true});
  const alpha = (pixels: Uint8Array) => Array.from(pixels).filter((_,index)=>index%4===3);
  expect(alpha(edged.pixels)).toEqual(alpha(plain.pixels));
  expect(edged.pixels).not.toEqual(plain.pixels);
});
