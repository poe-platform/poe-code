import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, exportHtml, type Camera } from "./index.js";

async function model(source = "cube([2,4,6]);") {
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (!geometry) throw new Error("Expected geometry");
  return geometry;
}

test("embeds the requested camera in the model's centered coordinate system", async () => {
  const camera: Camera = { eye: [11, 22, 43], target: [11, 22, 33], up: [1, 0, 0], projection: "perspective", fieldOfView: 60, height: 12 };
  const html = await exportHtml(await model("translate([10,20,30])cube([2,4,6]);"), { camera });
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view).toMatchObject({ target: [0, 0, 0], right: [0, -1, 0], up: [1, 0, 0], eye: [0, 0, 1], distance: 10, height: 12, fieldOfView: 60, perspective: true, custom: true });
});

test("keeps explicit camera targets at the packed coordinate origin", async () => {
  const html = await exportHtml(await model(), { camera: { eye: [3, 2, 13], target: [3, 2, 3], up: [0, 1, 0] } });
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view.target).toEqual([0, 0, 0]);
  expect(data.view.perspective).toBe(false);
  expect(data.view.height).toBeUndefined();
});

test.each([
  { eye: [0, 0, Infinity], target: [0, 0, 0] },
  { eye: [0, 0, 10], target: [NaN, 0, 0] },
  { eye: [0, 0, 10], target: [0, 0, 0], up: [0, 0, 1] },
  { eye: [0, 0, 0], target: [0, 0, 0] },
  { eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], height: 0 },
  { eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fieldOfView: 180 },
  { eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fieldOfView: NaN }
] satisfies Camera[])("rejects invalid HTML cameras before writing a viewer: %j", async camera => {
  await expect(exportHtml(await model(), { camera })).rejects.toThrow(/camera/);
});


test("preserves nearby HTML vertices when distant geometry moves the model center", async () => {
  const camera: Camera = { eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], height: 4 };
  const html = await exportHtml(await model("cube(2,center=true);translate([1e9,0,0])cube(2);"), { camera });
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  const compressed = data.vertices.map((chunk: string) => Uint8Array.from(atob(chunk), character => character.charCodeAt(0)));
  const vertices = new DataView(await new Response(new Blob(compressed).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const nearby: number[][] = [];
  for (let offset = 0; offset < vertices.byteLength; offset += 40) {
    const position = [0, 4, 8].map(axis => vertices.getFloat32(offset + axis, true) - data.view.target[axis / 4]);
    if (Math.hypot(...position) < 10) nearby.push(position);
  }
  expect(nearby).toHaveLength(36);
  for (let axis = 0; axis < 3; axis++) expect(new Set(nearby.map(point => point[axis]))).toEqual(new Set([-1, 1]));
});
