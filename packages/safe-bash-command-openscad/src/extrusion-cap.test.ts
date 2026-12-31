import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

test.each([-90, 90])("exports angular allocation at cap equality with twist %s", async twist => {
  const source = `$fa=14;$fs=0.99;linear_extrude(height=7,twist=${twist},slices=4)square([10,1]);`;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand().execute({ command: "openscad",
    args: createCommandArguments(["main.scad", "-o", "out.off", "--quiet"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } } });
  expect(result.exitCode).toBe(0);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
  const solid = await buildGeometry((await evaluateScad('import("/out.off");')).scene, { readFile: path => readFuseFile(fs, path) });
  if (solid?.dimension !== 3) throw new Error("Expected an exported solid");
  const sign = Math.sign(twist);
  const ring = solid.vertices.filter(p => p[2] === 3.5).map(([x, y]) => [(x - sign * y) / Math.SQRT2, (sign * x + y) / Math.SQRT2]);
  // OpenSCAD 2026.11-RC1 allocates [12,1,12,1], not the size-based [11,2,11,2].
  expect(ring).toHaveLength(26);
  for (const y of [0, 1]) for (let i = 0; i <= 12; i++)
    expect(ring).toContainEqual([expect.closeTo(10 * i / 12, 9), expect.closeTo(y, 9)]);
  expect(meshVolume(solid)).toBeCloseTo(72.39085950054934, 3);
});
