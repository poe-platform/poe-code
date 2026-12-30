import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

async function run(args: string[], source: string) {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand().execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(x => [...x])), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

// Native OpenSCAD 2021.01 and 2026.11-RC1 preserve source assignments in
// either command mode, while -D still overrides the source assignment.
for (const input of ["model.scad", "-"]) for (const module of [false, true]) {
  for (const preview of [false, true]) for (const defined of [undefined, false, true]) {
    test.each([[], ["--preview"], ["--render"], ["--preview", "--render"], ["--render", "--preview"]].map(flags => ({ flags })))(
      `preserves preview assignments with $flags (input=${input}, module=${module}, source=${preview}, define=${defined})`,
      async ({ flags }) => {
        const expected = defined ?? preview;
        const definitions = defined === undefined ? [] : ["-D", `$preview=${defined}`];
        for (const format of ["echo", "off"]) {
          const body = format === "echo" ? "echo($preview);" : "cube($preview?2:3);";
          const source = `$preview=${preview};` + (module ? `module show(){${body}}show();` : body);
          const result = await run([input, "-o", `out.${format}`, ...flags, ...definitions, ...(format === "off" ? ["--quiet"] : [])], source);
          try {
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toHaveLength(0);
            expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
            const output = new TextDecoder().decode(await readFuseFile(result.fs, `/out.${format}`));
            if (format === "echo") expect(output).toBe(`ECHO: ${expected}\n`);
            else {
              const tokens = output.trim().split(/\s+/);
              expect(tokens[0]).toBe("OFF");
              expect(Number(tokens[1])).toBe(8);
              const vertices = Array.from({ length: Number(tokens[1]) }, (_, index) => tokens.slice(4 + index * 3, 7 + index * 3).map(Number));
              const size = expected ? 2 : 3;
              for (const axis of [0, 1, 2]) {
                expect(Math.min(...vertices.map(vertex => vertex[axis]!))).toBe(0);
                expect(Math.max(...vertices.map(vertex => vertex[axis]!))).toBe(size);
              }
              const edges = new Map<string, number>();
              let volume = 0, offset = 4 + vertices.length * 3;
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
              expect(Math.abs(volume)).toBeCloseTo(size ** 3);
              for (const count of edges.values()) expect(count).toBe(2);
            }
          } finally { await result.fs.destroy(); }
        }
      }
    );
  }
}

