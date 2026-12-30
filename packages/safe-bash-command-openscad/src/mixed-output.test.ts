import { describe, expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import references from "./mixed-output.native.json" with { type: "json" };

async function run(source: string, formats: string[], flags: string[] = [], options: OpenScadCommandsOptions = {}, input = "model.scad") {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  try {
    const result = await createOpenScadCommand(options).execute({ command: "openscad",
      args: createCommandArguments([input, ...formats.flatMap(format => ["-o", `out.${format}`]), ...flags]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(source),
      stdout: { async write() { throw new Error("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/model.scad"))).toBe(source);
    const outputs: Record<string, string> = {};
    if (result.exitCode === 0) for (const format of formats)
      outputs[format] = new TextDecoder().decode(await readFuseFile(fs, `/out.${format}`));
    return { ...result, stderr, outputs };
  } finally { await fs.destroy(); }
}

function solid(off: string) {
  const tokens = off.trim().split(/\s+/);
  expect(tokens[0]).toBe("OFF");
  const vertices = Array.from({ length: Number(tokens[1]) }, (_, index) => tokens.slice(4 + index * 3, 7 + index * 3).map(Number));
  const edges = new Map<string, number>();
  let offset = 4 + vertices.length * 3, volume = 0;
  for (let face = 0; face < Number(tokens[2]); face++) {
    const count = Number(tokens[offset++]);
    const indices = tokens.slice(offset, offset + count).map(Number);
    offset += count;
    const a = vertices[indices[0]!]!;
    for (let triangle = 1; triangle < count - 1; triangle++) {
      const b = vertices[indices[triangle]!]!, c = vertices[indices[triangle + 1]!]!;
      volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!)
        + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!)
        + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
    for (let edge = 0; edge < count; edge++) {
      const key = [indices[edge]!, indices[(edge + 1) % count]!].sort((a, b) => a - b).join(",");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  for (const count of edges.values()) expect(count).toBe(2);
  return { vertices: vertices.map(vertex => vertex.join(",")).sort(), volume: Math.abs(volume) };
}

// Recorded with OpenSCAD 2026.11-RC1 using named inputs. 2021.01 crashes on
// mixed exports; neither its mixed outputs nor native mixed stdin are references.
describe.each(["echo first", "solid first"])("mixed output: %s", order => {
  test.each(references)("matches native $name and standalone exports", async ({ source, flags, echo, off }) => {
    const result = await run(source, order === "echo first" ? ["echo", "off"] : ["off", "echo"], flags);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.outputs.echo).toBe(echo);
    expect(solid(result.outputs.off!)).toEqual(solid(off));
    for (const format of ["echo", "off"]) {
      const standalone = await run(source, [format], flags);
      expect(standalone.exitCode, standalone.stderr).toBe(0);
      expect(result.outputs[format]).toBe(standalone.outputs[format]);
    }
  });
});

test.each([true, false])("CLI preview %s overrides the opposite source assignment in both modes", async preview => {
  const result = await run(`$preview=${!preview};echo($preview);cube($preview?2:3);`, ["echo", "off"], ["-D", `$preview=${preview}`]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.outputs.echo).toBe(`ECHO: ${preview}\n`);
  expect(solid(result.outputs.off!).volume).toBeCloseTo(preview ? 8 : 27);
});

test.each(["model.scad", "-"])("shares the input byte budget across modes for %s", async input => {
  const source = "echo($preview);cube($preview?2:3);";
  const result = await run(source, ["echo", "off"], [], { limits: { maxInputBytes: source.length } }, input);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.outputs.echo).toBe("ECHO: true\n");
  expect(solid(result.outputs.off!).volume).toBe(27);
});

test("shares the output byte budget across modes", async () => {
  const source = "echo($preview);cube();";
  const standalone = await run(source, ["off"]);
  const result = await run(source, ["echo", "off"], [], { limits: { maxOutputBytes: standalone.outputs.off!.length } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output byte limit exceeded");
});

test.each([true, false])("enforces evaluation limits in preview=%s", async preview => {
  const source = `if($preview==${preview}) echo([for(i=[0:1000]) i]);cube();`;
  const result = await run(source, ["echo", "off"], [], { limits: { maxSteps: 100 } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("evaluation step limit exceeded");
});

test("keeps quiet echo output empty without changing solid mode", async () => {
  const result = await run("echo($preview);cube($preview?2:3);", ["echo", "off"], ["--quiet"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.outputs.echo).toBe("");
  expect(result.stderr).toBe("");
  expect(solid(result.outputs.off!).volume).toBe(27);
});

test.each([true, false])("honors hard warnings in preview=%s", async preview => {
  const result = await run(`if($preview==${preview}) echo(unknown);cube();`, ["echo", "off"], ["--hardwarnings"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("stopped because --hardwarnings is enabled");
});
