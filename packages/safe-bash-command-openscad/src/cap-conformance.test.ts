import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

test.each([8, 32, 128])("exports %s straight L profiles within bounded geometry work", async count => {
  const source = `linear_extrude(height=1)for(i=[0:${count - 1}])translate([0,20*i])polygon([[0,0],[3,0],[3,1],[1,1],[1,3],[0,3]]);`;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand({ limits: { maxOperations: 1_000 * count } }).execute({
    command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", "--quiet"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  expect(result.exitCode, new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])))).toBe(0);
  expect(stdout).toEqual([]);
  expect(stderr).toEqual([]);
  const solid = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(fs, filename)
  });
  if (solid?.dimension !== 3) throw new Error("Expected an exported solid");
  expect(meshVolume(solid)).toBeCloseTo(5 * count, 9);
  expect(meshBounds(solid)).toEqual({ min: [0, 0, 0], max: [3, 20 * (count - 1) + 3, 1] });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
});
