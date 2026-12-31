import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { renderImage } from "./render.js";
import { encodePng } from "./png.js";
import { exportGeometry } from "./export.js";

async function geometry(source: string) {
  const result = await buildGeometry((await evaluateScad(source)).scene);
  if (!result) throw new Error("Expected geometry");
  return result;
}

test("renders lit solids with an opaque center and transparent background", async () => {
  const image = await renderImage(await geometry("cube(2,center=true);"), {width:64,height:48,background:[0,0,0,0]});
  expect(image.pixels).toHaveLength(64*48*4);
  expect(image.pixels[3]).toBe(0);
  expect(image.pixels[(24*64+32)*4+3]).toBe(255);
  expect(image.pixels.filter((_,i)=>i%4===3&&image.pixels[i]===255).length).toBeGreaterThan(100);
});

test("resolves depth independently of face order and supports perspective cameras", async () => {
  const model = await geometry("cube(2,center=true);");
  if (model.dimension !== 3) throw new Error("Expected mesh");
  const options = {width:32,height:32,camera:{eye:[4,5,6] as [number,number,number],target:[0,0,0] as [number,number,number],projection:"perspective" as const}};
  const a = await renderImage(model,options);
  const b = await renderImage({...model,faces:[...model.faces].reverse()},options);
  expect(a.pixels).toEqual(b.pixels);
});

test("renders 2D holes without filling their interiors", async () => {
  const image = await renderImage(await geometry("difference(){square(4,center=true);circle(1,$fn=16);}"), {width:40,height:40,background:[0,0,0,0]});
  expect(image.pixels[(20*40+20)*4+3]).toBe(0);
  expect(image.pixels[(20*40+30)*4+3]).toBe(255);
});

test("encodes a valid PNG containing the rendered RGBA bytes", async () => {
  const image = await renderImage(await geometry("cube(1);"),{width:12,height:8});
  const png = encodePng(image);
  expect([...png.slice(0,8)]).toEqual([137,80,78,71,13,10,26,10]);
  const view = new DataView(png.buffer,png.byteOffset,png.byteLength);
  expect(view.getUint32(16)).toBe(12); expect(view.getUint32(20)).toBe(8);
  const parts: Uint8Array[]=[];
  for(let offset=8;offset<png.length;){const n=view.getUint32(offset);if(new TextDecoder().decode(png.slice(offset+4,offset+8))==="IDAT")parts.push(png.slice(offset+8,offset+8+n));offset+=n+12;}
  const compressed=new Uint8Array(parts.reduce((sum,p)=>sum+p.length,0));
  let position=0;for(const part of parts){compressed.set(part,position);position+=part.length;}
  const raw=new Uint8Array(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  for(let row=0;row<8;row++){expect(raw[row*49]).toBe(0);expect([...raw.subarray(row*49+1,row*49+49)]).toEqual([...image.pixels.subarray(row*48,row*48+48)]);}
});

test("exports native model formats and escapes vector metadata", async () => {
  const cube = await geometry("cube(2);");
  const stl = await exportGeometry(cube,{format:"stl"});
  const view=new DataView(stl.buffer,stl.byteOffset,stl.byteLength);
  expect(view.getUint32(80,true)).toBe(12); expect(stl.length).toBe(84+12*50);
  expect(new TextDecoder().decode(await exportGeometry(cube,{format:"off"}))).toMatch(/^OFF\n8 6 0\n/);
  const region=await geometry("square(2);");
  const svg=new TextDecoder().decode(await exportGeometry(region,{format:"svg",title:'<script>&"'}));
  expect(svg).toContain("&lt;script&gt;&amp;&quot;"); expect(svg).toContain('fill-rule="evenodd"');
});

test("rejects oversized output before allocating and preserves abort reasons", async () => {
  const model=await geometry("cube(1);");
  await expect(renderImage(model,{width:10000,height:10000,maxPixels:100})).rejects.toThrow("pixel limit");
  await expect(exportGeometry(model,{format:"stl",maxOutputBytes:100})).rejects.toThrow("output byte limit");
  const reason=new Error("stop raster");
  await expect(renderImage(model,{signal:AbortSignal.abort(reason)})).rejects.toBe(reason);
});

test("uses model colors in raster output", async () => {
  const model = await geometry('color("red") cube(2,center=true);');
  const image = await renderImage(model,{width:24,height:24});
  const pixel = (12*24+12)*4;
  expect(image.pixels[pixel]).toBeGreaterThan(50);
  expect(image.pixels[pixel+1]).toBe(0);
  expect(image.pixels[pixel+2]).toBe(0);
});

test("exports a self-contained HTML viewer with safely embedded metadata", async () => {
  const { exportHtml } = await import("./html.js");
  const html = await exportHtml(await geometry("cube(2);"), {title:'</script><img src=x onerror=alert(1)>'});
  expect(html).toContain("<canvas");
  expect(html).toContain("application/json");
  expect(html).toContain("&lt;/script&gt;&lt;img");
  expect(html).not.toContain("<img src=x");
  expect(html).not.toMatch(/<script[^>]+src=/);
  expect(html).toContain("Reset view");
  await expect(exportHtml(await geometry("cube(2);"),{maxOutputBytes:100})).rejects.toThrow("output byte limit");
});

test("keeps small translated models visible after the HTML viewer converts positions to float32", async () => {
  const { exportHtml } = await import("./html.js");
  const html = await exportHtml(await geometry("translate([1e12,-1e12,1e12])cube([2,3,4]);"));
  const marker = '<script id="model" type="application/json">';
  const start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { vertices: string[] };
  const compressed = data.vertices.map(chunk => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const bytes = new Uint8Array(await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const view = new DataView(bytes.buffer);
  const positions = Float32Array.from({ length: bytes.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
  for (const [axis, expected] of [2,3,4].entries()) {
    const values = Array.from({ length: positions.length / 10 }, (_, i) => positions[i * 10 + axis]!);
    expect(Math.max(...values) - Math.min(...values)).toBe(expected);
  }
});

test("packs HTML positions, normals and translucent colors as portable float32 data", async () => {
  const { exportHtml } = await import("./html.js");
  const mesh = await geometry("color([0.2,0.4,0.6,0.5])cube([2,3,4]);");
  const html = await exportHtml(mesh, { title: "Pièce" });
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { vertices: string[]; radius: number; flat: boolean };
  expect(data.flat).toBe(false);
  expect(data.radius).toBeCloseTo(Math.hypot(2, 3, 4) / 2);
  const compressed = data.vertices.map(chunk => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const bytes = new Uint8Array(await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  expect(bytes).toHaveLength(12 * 3 * 10 * 4);
  const view = new DataView(bytes.buffer);
  for (let offset = 0; offset < bytes.length; offset += 40) {
    expect(Math.hypot(...[12, 16, 20].map(i => view.getFloat32(offset + i, true)))).toBe(1);
    expect([24, 28, 32, 36].map(i => view.getFloat32(offset + i, true))).toEqual([0.2, 0.4, 0.6, 0.5].map(Math.fround));
  }
  const size = new TextEncoder().encode(html).length;
  await expect(exportHtml(mesh, { title: "Pièce", maxOutputBytes: size })).resolves.toBe(html);
  await expect(exportHtml(mesh, { title: "Pièce", maxOutputBytes: size - 1 })).rejects.toThrow("output byte limit");
});

test("compresses large standalone viewers without changing the vertex payload", async () => {
  const { exportHtml } = await import("./html.js");
  const mesh = await geometry("sphere(r=10,$fn=64);");
  const html = await exportHtml(mesh);
  // The viewer includes thousands of triangles but should remain easy to share.
  expect(new TextEncoder().encode(html).length).toBeLessThan(150_000);
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { vertices: string[] };
  const compressed = data.vertices.map(chunk => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const packed = new DataView(await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const stl = await exportGeometry(mesh, { format: "stl" }), triangles = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const count = triangles.getUint32(80, true);
  expect(packed.byteLength).toBe(count * 120);
  for (let face = 0; face < count; face++) for (let vertex = 0; vertex < 3; vertex++) for (let axis = 0; axis < 3; axis++) {
    expect(packed.getFloat32(face * 120 + vertex * 40 + axis * 4, true)).toBe(triangles.getFloat32(84 + face * 50 + 12 + vertex * 12 + axis * 4, true));
  }
});

test("bounds compressed exports and cancels their streaming work", async () => {
  const { exportHtml } = await import("./html.js");
  const mesh = await geometry("sphere(r=10,$fn=64);");
  await expect(exportHtml(mesh, { maxOutputBytes: 20_000 })).rejects.toThrow("output byte limit");
  await expect(exportHtml(mesh, { maxOperations: 20 })).rejects.toThrow("operation limit");
  const controller = new AbortController(), reason = new Error("stop HTML compression");
  const pending = exportHtml(mesh, { signal: controller.signal });
  queueMicrotask(() => controller.abort(reason));
  await expect(pending).rejects.toBe(reason);
});


test.each(["orthographic", "perspective"] as const)("keeps nearby objects visible with distant offscreen geometry in %s", async projection => {
  const options = { width: 48, height: 48, camera: { eye: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], height: 4, projection } };
  const local = await renderImage(await geometry("cube(2,center=true);"), options);
  const distant = await renderImage(await geometry("cube(2,center=true);translate([1e9,0,0])cube(2);"), options);
  expect(distant.pixels).toEqual(local.pixels);
});
