import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(args: string[], source = "cube([2,3,4]);", options: OpenScadCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(x => [...x])), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

test.each([
  { twist: ",twist=90", volume: 31.0320116184 },
  { twist: "", volume: 31.3055535139 },
  { twist: ",twist=0", volume: 31.3055535139 }
])("exports anisotropically refined extrusion profiles with $twist", async ({ twist, volume }) => {
  const source = `linear_extrude(height=7${twist},slices=4,scale=[0.5,1.5])polygon([[0,0],[4,1],[2,3]]);`;
  const result = await run(["model.scad", "-o", "out.off", "--quiet"], source);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toEqual(new Uint8Array());
  expect(result.stderr).toBe("");
  const imported = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(result.fs, filename)
  });
  if (imported?.dimension !== 3) throw new Error("Expected an exported solid");
  // OpenSCAD 2026.11-RC1: [4,2,2] subdivisions with twist, [3,2,3] without.
  expect(imported.vertices.filter(p => p[2] === 3.5)).toHaveLength(8);
  expect(meshVolume(imported)).toBeCloseTo(volume, 4);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
});

test("exports the six-point extrusion profile for a fractional angular cap", async () => {
  const source = "$fa=70; linear_extrude(height=7,twist=90,slices=4) square([2,3]);";
  const result = await run(["model.scad", "-o", "out.off", "--quiet"], source);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toEqual(new Uint8Array());
  expect(result.stderr).toBe("");
  const imported = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(result.fs, filename)
  });
  if (imported?.dimension !== 3) throw new Error("Expected an exported solid");
  const middle = imported.vertices.filter(p => p[2] === 3.5)
    .map(([x, y]) => [(x - y) / Math.SQRT2, (x + y) / Math.SQRT2]);
  expect(middle).toHaveLength(6);
  for (const [x, y] of [[0,0],[2,0],[2,1.5],[2,3],[0,3],[0,1.5]])
    expect(middle).toContainEqual([expect.closeTo(x!, 6), expect.closeTo(y!, 6)]);
  expect(meshVolume(imported)).toBeCloseTo(44.7292343874, 4);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
});

