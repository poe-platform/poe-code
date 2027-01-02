import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import native from "./summary.native.json" with { type: "json" };

async function run(flags: string[], source = "cube([2,3,4]);", options: OpenScadCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(["model.scad", ...flags]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new TextDecoder().decode(new Uint8Array(stdout.flatMap(bytes => [...bytes]))),
    stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes]))) };
}

// Recorded with OpenSCAD 2026.11-RC1; independent mesh counts may add fields.
test.each(native)("matches native summary selection: $name", async ({ flags, expected }) => {
  const result = await run(["-o", "out.off", "--summary-file=summary.json", ...flags]);
  expect(result.exitCode, result.stderr).toBe(0);
  const summary = JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/summary.json")));
  if (expected === null) expect(summary).toBeNull();
  else if (expected.camera) {
    expect(summary.camera.translation).toEqual(expected.camera.translation);
    expect(summary.camera.fov).toBe(expected.camera.fov);
    expect(summary.camera.distance).toBeCloseTo(expected.camera.distance, 10);
    for (let axis = 0; axis < 3; axis++) expect(summary.camera.rotation[axis]).toBeCloseTo(expected.camera.rotation[axis]!, 10);
  } else expect(summary).toMatchObject(expected);
});

test("supports SDK defaults and explicit CLI overrides", async () => {
  const options = { summary: ["geometry", "bounding-box"], summaryFile: "sdk.json" };
  const sdk = await run(["-o", "out.off"], undefined, options);
  expect(sdk.exitCode, sdk.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(sdk.fs, "/sdk.json")))).toMatchObject({ geometry: { vertices: 8, facets: 6, bounding_box: { min: [0,0,0], max: [2,3,4] } } });
  const cli = await run(["-o", "out.off", "--summary=camera", "--summary-file=-"], undefined, options);
  expect(cli.exitCode, cli.stderr).toBe(0);
  expect(Object.keys(JSON.parse(cli.stdout))).toEqual(["camera"]);
  await expect(readFuseFile(cli.fs, "/sdk.json")).rejects.toMatchObject({ code: "ENOENT" });
});

test("writes summaries separately from model stdout and counts their bytes", async () => {
  const flags = ["-o", "-", "--export-format=off", "--summary=geometry", "--summary-file=summary.json"];
  const result = await run(flags);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout.startsWith("OFF\n8 6 0\n")).toBe(true);
  const bytes = await readFuseFile(result.fs, "/summary.json");
  const limited = await run(flags, undefined, { limits: { maxOutputBytes: new TextEncoder().encode(result.stdout).length + bytes.length - 1 } });
  expect(limited.exitCode).toBe(1); expect(limited.stderr).toContain("output byte limit exceeded");
  await expect(readFuseFile(limited.fs, "/summary.json")).rejects.toMatchObject({ code: "ENOENT" });
  const files = await run(["-o", "out.off", "--summary=geometry", "--summary-file=summary.json"], undefined, { limits: { maxFiles: 1 } });
  expect(files.exitCode).toBe(1); expect(files.stderr).toContain("output file limit");
});

test.each(["echo", "csg", "ast", "param"])("does not build geometry for %s summaries", async format => {
  const result = await run(["-o", `out.${format}`, "--summary=all", "--summary-file=summary.json"], 'import("missing.stl");');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  await expect(readFuseFile(result.fs, "/summary.json")).rejects.toMatchObject({ code: "ENOENT" });
});

test("retains the last animated frame in a summary file", async () => {
  const result = await run(["-o", "out.off", "--animate=2", "--summary=all", "--summary-file=summary.json"], "cube(2+$t);");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/summary.json")))).toMatchObject({ geometry: { bounding_box: { size: [2.5,2.5,2.5] } } });
  await expect(readFuseFile(result.fs, "/out00001.off")).resolves.toBeInstanceOf(Uint8Array);
});

test("reports real input-cache counters and millisecond duration", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValue(3_723_104);
  try {
    const result = await run(["-o", "out.off", "--summary=all", "--summary-file=-"]);
    expect(result.exitCode, result.stderr).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.cache).toEqual({ input_files: { entries: 1, bytes: 14, max_size: 16 * 1024 * 1024 } });
    expect(summary.time).toEqual({ hours: 1, minutes: 2, seconds: 3, milliseconds: 4, total: 3_723_004, time: "1:02:03.004" });
  } finally { clock.mockRestore(); }
});

test("prints requested human summaries on stderr and honors quiet", async () => {
  const flags = ["-o", "out.off", "--summary=geometry", "--summary=bounding-box"];
  const result = await run(flags);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(""); expect(result.stderr).toContain("Facets:"); expect(result.stderr).toContain("Bounding box:");
  const quiet = await run([...flags, "--quiet"]);
  expect(quiet.exitCode).toBe(0); expect(quiet.stderr).toBe("");
});

test("uses the fitted image camera and omits preview geometry statistics", async () => {
  const result = await run(["-o", "out.png", "--imgsize=16,16", "--summary=all", "--summary-file=-"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const summary = JSON.parse(result.stdout);
  expect(summary.geometry).toBeUndefined();
  expect(summary.camera.translation).toEqual([1,1.5,2]); expect(summary.camera.distance).toBeCloseTo(13.80172207283893, 10);
  const rendered = await run(["-o", "out.png", "--imgsize=16,16", "--render", "--summary=geometry", "--summary-file=-"]);
  expect(rendered.exitCode, rendered.stderr).toBe(0); expect(JSON.parse(rendered.stdout).geometry.facets).toBe(6);
});

test("does not add summaries for textual outputs sharing an evaluated mode", async () => {
  const result = await run(["-o", "out.png", "-o", "out.echo", "-o", "out.csg", "--imgsize=16,16", "--summary=camera", "--summary-file=-"]);
  expect(result.exitCode, result.stderr).toBe(0); expect(JSON.parse(result.stdout).camera.translation).toEqual([1,1.5,2]);
  const text = await run(["-o", "out.csg", "--summary=all", "--summary-file=summary.json"], undefined, { limits: { maxFiles: 1 } });
  expect(text.exitCode, text.stderr).toBe(0);
});

test("reports SDK camera orientation and explicit HTML viewpoints", async () => {
  const camera = { eye: [1,2,13] as [number,number,number], target: [1,2,3] as [number,number,number], up: [1,0,0] as [number,number,number], fieldOfView: 60 };
  const result = await run(["-o", "out.html", "--summary=camera", "--summary-file=-"], undefined, { camera });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ camera: { distance: 10, fov: 60, translation: [1,2,3], rotation: [0,0,270] } });
  // HTML's automatic viewer pose is interactive and is not the native CLI camera.
  const automatic = await run(["-o", "out.html", "--summary=camera", "--summary-file=-"]);
  expect(automatic.exitCode, automatic.stderr).toBe(0); expect(JSON.parse(automatic.stdout)).toBeNull();
});
