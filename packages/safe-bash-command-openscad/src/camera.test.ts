import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, renderImage, encodePng, type Camera, type RenderOptions } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

import { imageCamera } from "./camera.js";
import { parseArguments } from "./arguments.js";

const nativeColors: Pick<RenderOptions, "color" | "background"> = { color: [249/255,215/255,44/255,1], background: [1,1,229/255,1] };
const source = "cube([2,4,6]);";
async function run(args: string[], options: OpenScadCommandsOptions = {}, model = source) {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(model));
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
  expect(await readFuseFile(result.fs, "/model.png")).toEqual(encodePng(await renderImage(geometry, { width: 48, height: 32, camera, ...nativeColors })));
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
  expect(data.view).toMatchObject({ target: [0,0,0], eye: [1,0,0], up: [0,0,1], distance: 10, perspective: false });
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
  expect(await readFuseFile(result.fs, "/model.png")).toEqual(encodePng(await renderImage(geometry, { width: 32, height: 24, camera: fitted, ...nativeColors })));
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

// Native OpenSCAD uses rotation [55,0,25] and FOV 22.5; preview fitting
// includes the unit display slab, while rendered 2D geometry remains planar.
for (const preview of [false, true]) test.each([undefined, "o", "p"])(`keeps the native tilted 2D camera for preview=${preview}, projection=%s`, async projection => {
  const distance = preview ? 11.744754039047091 : 11.461706323468636, x = 55 * Math.PI / 180, z = 25 * Math.PI / 180;
  const direction = [Math.sin(x) * Math.sin(z), -Math.sin(x) * Math.cos(z), Math.cos(x)];
  const up = [-Math.cos(x) * Math.sin(z), Math.cos(x) * Math.cos(z), Math.sin(x)];
  const args = ["model.scad", "-o", "model.png", "--imgsize=120,90", preview ? "--preview" : "--render", ...(projection ? [`--projection=${projection}`] : [])];
  for (const target of [[0,0,0], [7,-3,0]]) {
    const model = `translate([${target}])square([4,2],center=true);`;
    const geometry = (await buildGeometry((await evaluateScad(model)).scene, { preview }))!;
    const control = await run([...args, `--camera=${target},55,0,25,${distance}`], {}, model);
    try {
      expect(control.exitCode, control.stderr).toBe(0);
      const png = await readFuseFile(control.fs, "/model.png");
      for (const flags of [[], ["--viewall"], ["--autocenter"], ["--viewall", "--autocenter"]]) {
        const camera = imageCamera(geometry, parseArguments([...args, ...flags]));
        expect(camera.target).toEqual(target);
        expect(camera.projection).toBe(projection === "o" ? "orthographic" : "perspective");
        expect(camera.fieldOfView).toBe(22.5);
        expect(camera.height).toBeCloseTo(distance * 2 * Math.tan(Math.PI / 16), 9);
        for (let axis = 0; axis < 3; axis++) {
          expect(camera.eye[axis]! - target[axis]!).toBeCloseTo(direction[axis]! * distance, 9);
          expect(camera.up![axis]).toBeCloseTo(up[axis]!, 9);
        }
        const options = { viewAll: flags.includes("--viewall"), autoCenter: flags.includes("--autocenter") };
        for (const result of [await run([...args, ...flags], {}, model), await run(args, options, model)]) {
          try {
            expect(result.exitCode, result.stderr).toBe(0);
            const actual = await readFuseFile(result.fs, "/model.png");
            expect(actual.length).toBe(png.length);
            expect(actual.every((byte, index) => byte === png[index])).toBe(true);
          } finally { await result.fs.destroy(); }
        }
      }
    } finally { await control.fs.destroy(); }
  }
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
