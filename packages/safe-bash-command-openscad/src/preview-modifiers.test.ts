import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import { imageCamera } from "./camera.js";
import { parseArguments } from "./arguments.js";
import fixtures from "./preview-modifiers.native.json" with { type: "json" };

async function run(source: string, flags: string[] = [], options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), errors: Uint8Array[] = [];
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(["-", "-o", "model.png", "-o", "model.html", "--imgsize=80,60", ...flags]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
  return { ...result, fs, stderr: new TextDecoder().decode(new Uint8Array(errors.flatMap(bytes => [...bytes]))) };
}
function model(bytes: Uint8Array) {
  const html = new TextDecoder().decode(bytes), marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  return JSON.parse(html.slice(start, html.indexOf("</script>", start))) as { ranges: { kind: string; count: number }[] };
}

test.each(fixtures.cases)("matches native $name pixels through the command", async fixture => {
  const result = await run(fixture.source, ["--imgsize=200,150", "--camera=0,0,0,55,0,25,100", "--projection=o"]);
  try {
    expect(result.exitCode, result.stderr).toBe(0);
    const png = await readFuseFile(result.fs, "/model.png"), view = new DataView(png.buffer, png.byteOffset, png.byteLength), chunks: Uint8Array<ArrayBuffer>[] = [];
    for (let offset = 8; offset < png.length;) {
      const size = view.getUint32(offset);
      if (new TextDecoder().decode(png.subarray(offset + 4, offset + 8)) === "IDAT") chunks.push(png.slice(offset + 8, offset + 8 + size));
      offset += size + 12;
    }
    const raw = new Uint8Array(await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
    for (const { x, y, rgba } of fixture.samples) for (let channel = 0; channel < 4; channel++)
      expect(Math.abs(raw[y * 801 + 1 + x * 4 + channel]! - rgba[channel]!)).toBeLessThanOrEqual(1);
  } finally { await result.fs.destroy(); }
});

// OpenSCAD 2026.11-RC1 --preview --summary=camera; planar previews use a unit slab.
test.each([
  { source: "%square([4,2],center=true);", target: [0,0,0], distance: 11.744754039047091 },
  { source: "rotate([45,0,0])square([4,2],center=true);", target: [0,0,0], distance: 12.814577238707532 },
  { source: "translate([0,0,10])square([4,2],center=true);", target: [0,0,10], distance: 11.744754039047091 },
  { source: "cube(2);%translate([20,0,0])cube(2);", target: [11,1,1], distance: 56.84821467203563 },
  { source: "%translate([20,0,0])square([4,2],center=true);", target: [20,0,0], distance: 11.744754039047091 }
])("fits native preview bounds for $source", async ({ source, target, distance }) => {
  const geometry = (await buildGeometry((await evaluateScad(source)).scene, { preview: true }))!;
  const camera = imageCamera(geometry, parseArguments(["model.scad", "-o", "model.png"]));
  expect(camera.target).toEqual(target);
  expect(Math.hypot(...camera.eye.map((value, axis) => value - camera.target[axis]!))).toBeCloseTo(distance, 9);
});

test.each(["%cube(10,center=true);", "%square(10,center=true);"])("renders background-only PNG and HTML: %s", async source => {
  const result = await run(source);
  try {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(model(await readFuseFile(result.fs, "/model.html")).ranges.some(range => range.kind === "background" && range.count > 0)).toBe(true);
    expect((await readFuseFile(result.fs, "/model.png")).length).toBeGreaterThan(100);
  } finally { await result.fs.destroy(); }
});

test.each([
  { flags: [], options: {}, highlight: true },
  { flags: ["-D", "$preview=false"], options: {}, highlight: true },
  { flags: ["--render", "-D", "$preview=true"], options: {}, highlight: false },
  { flags: [], options: { preview: false }, highlight: false },
  { flags: ["--preview"], options: { preview: false }, highlight: true }
])("selects display layers independently of source variables: $flags $options", async ({ flags, options, highlight }) => {
  const result = await run("#cube(10);", [...flags, "-o", "model.off"], options);
  try {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(model(await readFuseFile(result.fs, "/model.html")).ranges.some(range => range.kind === "highlight")).toBe(highlight);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.off"))).toMatch(/^OFF\n8 6 0\n/);
  } finally { await result.fs.destroy(); }
});

// Native accepts empty PNG exports in both modes; solid exports still reject emptiness.
for (const flags of [[], ["--render"]]) test.each(["", "cube(0);", "*cube(10);"])(`exports blank images for ${flags}: %s`, async source => {
  const result = await run(source, flags);
  try {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(model(await readFuseFile(result.fs, "/model.html")).ranges.every(range => range.count === 0)).toBe(true);
    expect((await readFuseFile(result.fs, "/model.png")).subarray(0, 8)).toEqual(new Uint8Array([137,80,78,71,13,10,26,10]));
  } finally { await result.fs.destroy(); }
});

test("keeps the native default camera for an empty scene", () => {
  const camera = imageCamera({ dimension: 3, vertices: [], faces: [] }, parseArguments(["model.scad", "-o", "model.png"]));
  expect(Math.hypot(...camera.eye)).toBeCloseTo(140, 9);
});
