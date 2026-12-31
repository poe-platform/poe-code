import { expect, test } from "vitest";
import { renderImage } from "./render.js";
import { exportHtml } from "./html.js";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import type { Color, Geometry } from "./mesh.js";

const empty: Geometry = { dimension: 3, vertices: [], faces: [] };
const top: Color = [0, 0.25, 0.5, 1], bottom: Color = [1, 0.75, 0, 0];

test("raster backgrounds interpolate at pixel centers including alpha", async () => {
  const image = await renderImage(empty, { width: 2, height: 2, background: top, backgroundBottom: bottom });
  expect([...image.pixels]).toEqual([64, 96, 96, 191, 64, 96, 96, 191, 191, 159, 32, 64, 191, 159, 32, 64]);
  const single = await renderImage(empty, { width: 1, height: 1, background: top, backgroundBottom: bottom });
  expect([...single.pixels]).toEqual([128, 128, 64, 128]);
});

test("HTML embeds background endpoints and fallback colors while preserving model colors", async () => {
  const mesh = (await buildGeometry((await evaluateScad('cube();translate([2,0,0])color("red")cube();')).scene))!;
  const color: Color = [0.1, 0.2, 0.3, 0.4];
  const html = await exportHtml(mesh, { background: top, backgroundBottom: bottom, color });
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { background: Color; backgroundBottom: Color; vertices: string[] };
  expect(data.background).toEqual(top); expect(data.backgroundBottom).toEqual(bottom);
  const chunks = data.vertices.map(chunk => Uint8Array.from(atob(chunk), c => c.charCodeAt(0)));
  const bytes = await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), view = new DataView(bytes);
  const colors = new Set<string>();
  for (let offset = 0; offset < bytes.byteLength; offset += 40) colors.add(JSON.stringify([24, 28, 32, 36].map(i => view.getFloat32(offset + i, true))));
  expect(colors).toEqual(new Set([JSON.stringify(color.map(Math.fround)), JSON.stringify([1, 0, 0, 1])]));
});

for (const renderer of [renderImage, exportHtml]) {
  for (const key of ["background", "backgroundBottom", "color", "cutColor"] as const) test(`${renderer.name} rejects invalid ${key} even for an empty model`, async () => {
    for (const value of [[0, 0, 0], [0, NaN, 0, 1], [0, 0, Infinity, 1]])
      await expect(renderer(empty, { [key]: value as Color })).rejects.toThrow(`${key} must be finite RGBA`);
  });
  test(`${renderer.name} preserves cancellation before background work`, async () => {
    const reason = new Error("stop background");
    await expect(renderer(empty, { background: top, backgroundBottom: bottom, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
}

test("raster and HTML distinguish subtraction surfaces without overriding explicit model colors", async () => {
  const source = 'difference(){cube(10,center=true);cylinder(h=12,r=3,center=true,$fn=16);}';
  for (const explicit of [false, true]) {
    const geometry = (await buildGeometry((await evaluateScad((explicit ? 'color("lime")' : "") + source)).scene))!;
    const options = { color: [0,0,1,1] as Color, cutColor: [1,0,0,1] as Color, background: [0,0,0,1] as Color };
    const raster = await renderImage(geometry, { ...options, width: 40, height: 40 });
    const red = raster.pixels.filter((n, i) => i % 4 === 0 && n > 30).length;
    const blue = raster.pixels.filter((n, i) => i % 4 === 2 && n > 30).length;
    expect(red > 0).toBe(!explicit); expect(blue > 0).toBe(!explicit);
    const html = await exportHtml(geometry, options), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
    const data = JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { vertices: string[] };
    const chunks = data.vertices.map(chunk => Uint8Array.from(atob(chunk), c => c.charCodeAt(0)));
    const bytes = await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), view = new DataView(bytes), colors = new Set<string>();
    for (let offset = 0; offset < bytes.byteLength; offset += 40) colors.add(JSON.stringify([24,28,32,36].map(i => view.getFloat32(offset + i, true))));
    expect(colors).toEqual(new Set(explicit ? ["[0,1,0,1]"] : ["[0,0,1,1]", "[1,0,0,1]"]));
  }
});

for (const renderer of [renderImage, exportHtml]) test(`${renderer.name} validates lighting controls`, async () => {
  await expect(renderer(empty, { lighting: "yes" as unknown as boolean })).rejects.toThrow("lighting must be a boolean");
});

test("solid lighting can be disabled while the HTML viewer retains its model dimension", async () => {
  const geometry = (await buildGeometry((await evaluateScad('color([0.4,0.4,0.4])cube(10,center=true);')).scene))!;
  const image = await renderImage(geometry, { width: 40, height: 40, lighting: false });
  expect([...image.pixels.slice((20*40+20)*4, (20*40+20)*4+4)]).toEqual([102,102,102,255]);
  const html = await exportHtml(geometry, { lighting: false }), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  expect(JSON.parse(html.slice(start, html.indexOf("</script>", start)))).toMatchObject({ flat: false, lighting: false });
});
