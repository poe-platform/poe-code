import { describe, expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";

async function run(args: string[], source: string, options: OpenScadCommandsOptions = {}, command = createOpenScadCommand(options)) {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await command.execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(x => [...x])), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

// Native OpenSCAD 2021.01 and 2026.11-RC1 ignore mode flags for solid exports.
describe.each(["model.scad", "-"])("solid preview evaluation from %s", input => {
  describe.each([false, true])("module wrapped: %s", wrapped => {
    describe.each([
      [], ["--preview"], ["--render"], ["--render", "--preview"], ["--preview", "--render"]
    ].map(flags => ({ flags })))("mode flags $flags", ({ flags }) => {
      test.each([
        { assignment: "", defines: [], size: 3 },
        { assignment: "$preview=true;", defines: [], size: 2 },
        { assignment: "$preview=false;", defines: [], size: 3 },
        { assignment: "", defines: ["-D", "$preview=true"], size: 2 },
        { assignment: "", defines: ["-D", "$preview=false"], size: 3 },
        { assignment: "$preview=false;", defines: ["-D", "$preview=true"], size: 2 },
        { assignment: "$preview=true;", defines: ["-D", "$preview=false"], size: 3 }
      ])("preserves $assignment $defines", async ({ assignment, defines, size }) => {
        const cube = "cube($preview?2:3);";
        const source = assignment + (wrapped ? `module model(){${cube}}model();` : cube);
        const result = await run([input, "-o", "out.off", "--quiet", ...flags, ...defines], source);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toHaveLength(0);
        expect(result.stderr).toBe("");
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
        const tokens = new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")).trim().split(/\s+/);
        expect(tokens[0]).toBe("OFF");
        expect(Number(tokens[1])).toBe(8);
        const vertices = Array.from({ length: 8 }, (_, index) => tokens.slice(4 + index * 3, 7 + index * 3).map(Number));
        expect(vertices.map(vertex => vertex.join(",")).sort()).toEqual(
          [0, size].flatMap(x => [0, size].flatMap(y => [0, size].map(z => `${x},${y},${z}`))).sort()
        );
      });
    });
  });
});

test.each(["stl", "asciistl", "off", "obj", "amf", "svg", "dxf"])("ignores preview flags for %s exports", async format => {
  const result = await run(["model.scad", "-o", `out.${format}`, "--preview"],
    `echo($preview); ${["svg", "dxf"].includes(format) ? "square();" : "cube();"}`);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("ECHO: false\n");
});

test("ignores preview flags when a solid is exported alongside echo output", async () => {
  const result = await run(["model.scad", "-o", "out.echo", "-o", "out.off", "--preview"], "echo($preview); cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe("ECHO: false\n");
});

test("preserves command-level preview definitions for solid exports", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--render"], "echo($preview); cube();", { defines: { $preview: true } });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("ECHO: true\n");
});

test("uses the explicit solid format when exporting stdin to stdout", async () => {
  const result = await run(["-", "-o", "-", "--export-format=off", "--preview"], "echo($preview); cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("ECHO: false\n");
  expect(new TextDecoder().decode(result.stdout)).toMatch(/^OFF\n/);
});

test.each(["png", "html"])("retains preview flags for %s output", async format => {
  const result = await run(["model.scad", "-o", `out.${format}`, "--preview", "--imgsize=8,8"], "echo($preview); cube();");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("ECHO: true\n");
});

