import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, renderImage, encodePng, type Camera } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

import { imageCamera } from "./camera.js";
import { parseArguments } from "./arguments.js";

const source = "cube([2,4,6]);";
async function run(args: string[], options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

test("uses the SDK camera for both PNG and offline HTML", async () => {
  const camera: Camera = { eye: [1,2,13], target: [1,2,3], up: [1,0,0], projection: "perspective", fieldOfView: 60, height: 12 };
  const result = await run(["model.scad", "-o", "model.png", "-o", "model.html", "--imgsize=48,32"], { camera });
  expect(result.exitCode, result.stderr).toBe(0);
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (!geometry) throw new Error("Expected geometry");
  expect(await readFuseFile(result.fs, "/model.png")).toEqual(encodePng(await renderImage(geometry, { width: 48, height: 32, camera })));
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view).toMatchObject({ target: [0,0,0], up: [1,0,0], distance: 10, height: 12, fieldOfView: 60, perspective: true });
});

test("explicit CLI camera and projection override the SDK camera", async () => {
  const result = await run(["model.scad", "-o", "model.html", "--camera=10,0,0,0,0,0", "--projection=o"], {
    camera: { eye: [1,2,13], target: [1,2,3], up: [0,1,0], projection: "perspective", height: 12 }
  });
  expect(result.exitCode, result.stderr).toBe(0);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view).toMatchObject({ target: [-1,-2,-3], eye: [1,0,0], up: [0,0,1], distance: 10, perspective: false });
  expect(data.view.height).toBeCloseTo(3.9782473476, 9);
  expect(data.view.fieldOfView).toBe(22.5);
});

test("projection alone overrides the SDK projection while retaining its pose", async () => {
  const result = await run(["model.scad", "-o", "model.html", "--projection=p"], {
    camera: { eye: [1,2,13], target: [1,2,3], up: [0,1,0], height: 12 }
  });
  expect(result.exitCode, result.stderr).toBe(0);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view).toMatchObject({ target: [0,0,0], distance: 10, height: 12, perspective: true });
});

test("camera settings do not affect mesh exports", async () => {
  const result = await run(["model.scad", "-o", "model.off"], { camera: { eye: [0,0,0], target: [0,0,0] } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.off"))).toMatch(/^OFF\n8 6 0\n/);
});

test("SDK fitting and centering share the PNG, HTML and POV camera", async () => {
  const camera: Camera = { eye: [0,0,10], target: [0,0,0], up: [0,1,0], fieldOfView: 60, height: 99 };
  const result = await run(["model.scad", "-o", "model.png", "-o", "model.html", "-o", "model.pov", "--imgsize=32,24"], { camera, viewAll: true, autoCenter: true });
  expect(result.exitCode, result.stderr).toBe(0);
  const radius = Math.sqrt(56) / 2, distance = radius / Math.sin(Math.PI / 6);
  const fitted: Camera = { ...camera, target: [1,2,3], eye: [1,2,3 + distance], height: distance * 2 * Math.tan(Math.PI / 6) };
  const geometry = await buildGeometry((await evaluateScad(source)).scene);
  if (!geometry) throw new Error("Expected model");
  expect(await readFuseFile(result.fs, "/model.png")).toEqual(encodePng(await renderImage(geometry, { width: 32, height: 24, camera: fitted })));
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view.target).toEqual([0,0,0]);
  expect(data.view.distance).toBeCloseTo(distance, 10);
  expect(data.view.height).toBeCloseTo(fitted.height!, 10);
  const pov = new TextDecoder().decode(await readFuseFile(result.fs, "/model.pov"));
  expect(pov).toContain(`location <${fitted.eye.join(",")}>`);
  expect(pov).toContain("direction <0,0,-1>");
  expect(camera).toEqual({ eye: [0,0,10], target: [0,0,0], up: [0,1,0], fieldOfView: 60, height: 99 });
});

test("CLI fitting overrides disabled SDK fitting and keeps the CLI field of view", async () => {
  const result = await run(["model.scad", "-o", "model.html", "--camera=0,0,50,0,0,0", "--viewall", "--autocenter"], {
    camera: { eye: [20,30,40], target: [0,0,0], fieldOfView: 60 }, viewAll: false, autoCenter: false
  });
  expect(result.exitCode, result.stderr).toBe(0);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  expect(data.view.target).toEqual([0,0,0]);
  expect(data.view.fieldOfView).toBe(22.5);
  expect(data.view.distance).toBeCloseTo(Math.sqrt(56) / 2 / Math.sin(Math.PI / 16), 10);
});

test("the automatic HTML viewer retains responsive fitting", async () => {
  const result = await run(["model.scad", "-o", "model.html"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html")), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  expect(JSON.parse(html.slice(start, html.indexOf("</script>", start))).view.custom).toBe(false);
});

// Pixel bounds recorded from OpenSCAD 2026.11-RC1, 400x300, cube(10,center=true).
test.each([
  { values: "0,0,100,0,0,0", projection: "o", bounds: [162,112,238,188] },
  { values: "0,0,100,0,0,0", projection: "p", bounds: [160,110,240,190] },
  { values: "0,0,0,0,0,0,100", projection: "o", bounds: [162,112,238,188] },
  { values: "0,0,0,0,0,0,100", projection: "p", bounds: [160,110,240,190] }
])("matches native camera scale: $values projection=$projection", async row => {
  const model = await evaluateScad("cube(10,center=true);"), geometry = (await buildGeometry(model.scene))!;
  const args = parseArguments(["model.scad", "-o", "model.png", "--camera=" + row.values, "--projection=" + row.projection]);
  const image = await renderImage(geometry, { camera: imageCamera(geometry, args), width: 400, height: 300, background: [0,0,0,0] });
  const bounds = [Infinity,Infinity,-Infinity,-Infinity];
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (image.pixels[(y * image.width + x) * 4 + 3]) {
    bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
    bounds[2] = Math.max(bounds[2]!, x + 1); bounds[3] = Math.max(bounds[3]!, y + 1);
  }
  for (let i = 0; i < 4; i++) expect(Math.abs(bounds[i]! - row.bounds[i]!)).toBeLessThanOrEqual(1);
});
