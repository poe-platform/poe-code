import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import { createOpenScadCommand } from "./index.js";

// Warning presence, status, echoes and cube output recorded with OpenSCAD
// 2021.01 and 2026.11-RC1. These tests use only an in-memory filesystem.
const functions = ["abs", "sign", "floor", "ceil", "round", "sqrt", "exp", "ln", "sin", "cos", "tan", "asin", "acos", "atan"];
const cases = functions.flatMap(name => ['"x"', "true", "undef", "[]", "[1]", "", "1,2"].map(args => ({
  expression: `${name}(${args})`, echo: "ECHO: undef", warning: `${name}() ${args === "" || args === "1,2" ? "number of parameters does not match" : "parameter could not be converted"}`
})));
cases.push(...[
  { expression: "abs(-1)", echo: "ECHO: 1" },
  { expression: "sin(0)", echo: "ECHO: 0" },
  { expression: "sqrt(-1)", echo: "ECHO: nan" },
  { expression: "ln(-1)", echo: "ECHO: nan" },
  { expression: "ln(0)", echo: "ECHO: -inf" },
  { expression: "asin(2)", echo: "ECHO: nan" },
  { expression: "acos(2)", echo: "ECHO: nan" }
].map(row => ({ ...row, warning: "" })));

for (const hard of [false, true]) {
  test.each(cases)(`matches native unary math $expression (hard=${hard})`, async ({ expression, echo, warning }) => {
    const source = `\necho(${expression});cube(1);`;
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
      const result = await createOpenScadCommand().execute({
        command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", ...hard ? ["--hardwarnings"] : []]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
      const rejected = hard && warning !== "";
      expect(result.exitCode).toBe(rejected ? 1 : 0);
      expect(stdout).toEqual([]);
      if (warning) {
        expect(diagnostics).toContain(`WARNING: ${warning}`);
        expect(diagnostics).toContain("in file /main.scad, line 2");
      } else expect(diagnostics).not.toContain("WARNING:");
      if (rejected) {
        expect(diagnostics).not.toContain("ECHO:");
        await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(diagnostics).toContain(`${echo}\n`);
        const mesh = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
          readFile: filename => readFuseFile(fs, filename)
        });
        if (mesh?.dimension !== 3) throw new Error("Expected an exported cube");
        expect(meshVolume(mesh)).toBeCloseTo(1, 12);
      }
      expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
    } finally {
      await fs.destroy();
    }
  });
}
