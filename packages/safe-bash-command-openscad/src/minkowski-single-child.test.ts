import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

// Native OpenSCAD 2021.01 and 2026.11-RC1 retain this 2x3x1 prism.
test.each([
  ["direct", "square([2,3]);", 7, 0],
  ["disabled before", "*cube(2);square([2,3]);", 7, 0],
  ["disabled after", "square([2,3]);*cube(2);", 7, 0],
  ["background", "square([2,3]);%cube(2);", 7, 0],
  ["conditional", "if(true)square([2,3]);", 7, 0],
  ["absent sibling", "square([2,3]);if(false)cube(2);", 7, 0],
  ["module", "module piece(){square([2,3]);}piece();", 7, 0],
  ["loop", "for(i=[0:0])square([2,3]);", 7, 0],
  ["mixed dimensions", "square([2,3]);cube(2);", 1, 2],
  ["pair", "square([2,3]);square([1,3]);", 19, 0],
  ["zero area", "square([2,3]);square(0);", 1, 0]
] as const)("exports the native Minkowski result: %s", async (_name, children, volume, warnings) => {
  const source = `linear_extrude(1)minkowski(){${children}}translate([20,0,0])cube(1);`;
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand().execute({
    command: "openscad", args: createCommandArguments(["model.scad", "-o", "out.off"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { expect(bytes.length).toBe(0); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
  expect(result.exitCode, diagnostics).toBe(0);
  expect(diagnostics.match(/WARNING:/g) ?? []).toHaveLength(warnings);
  if (!warnings) expect(diagnostics).toBe("");
  const geometry = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(fs, filename)
  });
  if (geometry?.dimension !== 3) throw new Error("Expected an exported solid");
  expect(meshVolume(geometry)).toBeCloseTo(volume, 6);
  if (volume === 7) expect(meshBounds(geometry)).toEqual({ min: [0, 0, 0], max: [21, 3, 1] });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/model.scad"))).toBe(source);
});
