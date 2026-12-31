import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, renderImage, encodePng, type Camera } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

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
  expect(data.view.height).toBeUndefined();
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
