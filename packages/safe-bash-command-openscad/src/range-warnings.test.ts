import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

// Status, warnings, echoes and cube geometry recorded with OpenSCAD 2021.01
// and 2026.11-RC1. Native executables are not needed to replay these cases.
const ranges = [
  { range: "[1:-1:3]", count: 0, warning: "begin is smaller than the end, but step is negative" },
  { range: "[3:-1:1]", count: 3 },
  { range: "[1:-1:1]", count: 1 },
  { range: "[1:1:3]", count: 3 },
  { range: "[3:1:1]", count: 0, warning: "begin is greater than the end, but step is positive" },
  { range: "[1:1:1]", count: 1 }
];

for (const consumer of ["for", "chr", "unused"]) for (const hard of [false, true]) for (const quiet of [false, true]) {
  test.each(ranges)(`matches native range $range (${consumer}, hard=${hard}, quiet=${quiet})`, async ({ range, count, warning }) => {
    const source = consumer === "for" ? `echo(len([for(x=${range})x]));cube(1);`
      : consumer === "chr" ? `echo(len(chr(${range})));cube(1);` : `r=${range};echo(7);cube(1);`;
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
      const flags = ["main.scad", "-o", "out.off", ...hard ? ["--hardwarnings"] : [], ...quiet ? ["--quiet"] : []];
      const result = await createOpenScadCommand().execute({
        command: "openscad", args: createCommandArguments(flags).args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
      const rejected = hard && warning !== undefined;
      expect(result.exitCode).toBe(rejected ? 1 : 0);
      expect(stdout).toEqual([]);
      if (quiet) expect(diagnostics).toBe("");
      else {
        if (warning) expect(diagnostics).toContain(`WARNING: ${warning} in file /main.scad, line 1`);
        else expect(diagnostics).not.toContain("WARNING:");
        // Echo ordering during hardwarnings is a separate compatibility boundary.
        if (!rejected) expect(diagnostics).toContain(`ECHO: ${consumer === "unused" ? 7 : count}\n`);
      }
      if (rejected) await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
      else {
        const mesh = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
          readFile: filename => readFuseFile(fs, filename)
        });
        if (mesh?.dimension !== 3) throw new Error("Expected an exported cube");
        expect(meshVolume(mesh)).toBeCloseTo(1, 12);
        for (const axis of [0, 1, 2] as const) {
          expect(Math.min(...mesh.vertices.map(vertex => vertex[axis]))).toBe(0);
          expect(Math.max(...mesh.vertices.map(vertex => vertex[axis]))).toBe(1);
        }
      }
      expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
    } finally {
      await fs.destroy();
    }
  });
}
