import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";
import { customizerDefinitions } from "./customizer.js";
import native from "./customizer-vectors.native.json" with { type: "json" };

function geometry(off: string) {
  const tokens = off.trim().split(/\s+/);
  expect(tokens.shift()).toBe("OFF");
  const vertexCount = Number(tokens.shift()), faceCount = Number(tokens.shift());
  tokens.shift();
  const vertices = Array.from({ length: vertexCount }, () => [Number(tokens.shift()), Number(tokens.shift()), Number(tokens.shift())]);
  let volume = 0;
  for (let i = 0; i < faceCount; i++) {
    const face = Array.from({ length: Number(tokens.shift()) }, () => Number(tokens.shift()));
    for (let j = 1; j + 1 < face.length; j++) {
      const [a, b, c] = [vertices[face[0]!]!, vertices[face[j]!]!, vertices[face[j + 1]!]!];
      volume += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!)
        + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!)
        + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
  }
  return {
    min: [0, 1, 2].map(axis => Math.min(...vertices.map(vertex => vertex[axis]!))),
    max: [0, 1, 2].map(axis => Math.max(...vertices.map(vertex => vertex[axis]!))),
    volume: Math.abs(volume)
  };
}

for (const declaration of ["source", "cli", "sdk"]) for (const selection of ["cli", "sdk"]) {
  test.each(native.cases)(`${declaration} vector declaration with ${selection} preset: $initial → $saved`, async row => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const source = `size=${declaration === "source" ? JSON.stringify(row.initial) : "99"};\necho(size);cube([size[0]+5,1,1]);\n`;
    const parameters = JSON.stringify({ parameterSets: { Saved: { size: JSON.stringify(row.saved) } } });
    try {
      await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
      await writeFuseFile(fs, "/presets.json", new TextEncoder().encode(parameters));
      for (const format of ["param", "off"]) {
        stdout.length = 0; stderr.length = 0;
        const command = createOpenScadCommand({
          ...selection === "sdk" ? { parameterFile: "presets.json", parameterSet: "Saved" } : {},
          ...declaration === "sdk" ? { defines: { size: row.initial } } : {}
        });
        const result = await command.execute({
          command: "openscad", args: createCommandArguments(["main.scad", "-o", `out.${format}`,
            ...selection === "cli" ? ["-p", "presets.json", "-P", "Saved"] : [],
            ...declaration === "cli" ? ["-D", `size=${JSON.stringify(row.initial)}`] : []]).args,
          fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }
        });
        const errors = stderr.map(bytes => new TextDecoder().decode(bytes)).join("");
        expect(result.exitCode, errors).toBe(0);
        expect(stdout).toEqual([]);
        expect(errors).toBe(row.echo);
        const output = new TextDecoder().decode(await readFuseFile(fs, `/out.${format}`));
        if (format === "param") expect(JSON.parse(output)).toEqual(row.parameters);
        else {
          const actual = geometry(output), expected = geometry(row.off);
          expect(actual.min).toEqual(expected.min);
          expect(actual.max).toEqual(expected.max);
          expect(actual.volume).toBeCloseTo(expected.volume, 10);
          expect(actual.volume).toBeCloseTo(row.saved[0]! + 5, 10);
        }
      }
      expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/presets.json"))).toBe(parameters);
    } finally { await fs.destroy(); }
  });
}

for (const declaration of ["source", "cli", "sdk"]) {
  test.each(["[]", "[4,5]", "[4,5,6,7,8]", "[true]", '["4"]', "[[4]]", "[undef]", "[1e999]", "[2+2]", "[4,]", "[4];echo(999)"])(
    `${declaration} one-element vector rejects invalid saved value %s`, async saved => {
      const result = await customizerDefinitions(declaration === "source" ? "size=[2];" : "size=99;", { size: saved }, {
        ...declaration === "cli" ? { definitions: "size=[2];" } : {},
        ...declaration === "sdk" ? { defines: { size: [2] } } : {}
      });
      expect(result).toEqual({ definitions: "", warnings: [], values: {} });
    }
  );

  test.each([
    { initial: [], value: "[]" }, { initial: [1, 2, 3, 4, 5], value: "[1,2,3,4,5]" },
    { initial: [true], value: "[true]" }, { initial: ["2"], value: '["2"]' },
    { initial: [[2]], value: "[[2]]" }, { initial: [Infinity], value: "[1e999]" }
  ])(
    `${declaration} rejects unsupported initial vector $value`, async ({ initial, value }) => {
      const result = await customizerDefinitions(declaration === "source" ? `size=${value};` : "size=99;", { size: "[4]" }, {
        ...declaration === "cli" ? { definitions: `size=${value};` } : {},
        ...declaration === "sdk" ? { defines: { size: initial } } : {}
      });
      expect(result).toEqual({ definitions: "", warnings: [], values: {} });
    }
  );
}
