import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

// Recorded OpenSCAD 2026.11-RC1 parameter exports and model echoes.
for (const sdk of [false, true]) test.each([
  { declared: -2, range: "[0:10]", saved: undefined, initial: -2, min: -2, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: "not a value", initial: -2, min: -2, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: "4", initial: 4, min: 0, max: 10, step: 1 },
  { declared: -2, range: "[0:10]", saved: "-3", initial: -2, min: -2, max: 10, step: 1 },
  { declared: 12, range: "[0:10]", saved: undefined, initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[0:10]", saved: "not a value", initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[0:10]", saved: "4", initial: 4, min: 0, max: 10, step: 1 },
  { declared: 12, range: "[0:10]", saved: "20", initial: 12, min: 0, max: 12, step: 1 },
  { declared: 12, range: "[-5:10]", saved: "-3", initial: -3, min: -5, max: 10, step: 1 },
  { declared: -2, range: "[0:2:10]", saved: "4", initial: 4, min: 0, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: undefined, initial: [-2, 12], min: -2, max: 12, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: "not a value", initial: [-2, 12], min: -2, max: 12, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: "[4,5]", initial: [4, 5], min: 0, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: "[-3,-2]", initial: [-2, -2], min: -2, max: 10, step: 2 },
  { declared: [-2, 12], range: "[0:2:10]", saved: "[20,21]", initial: [12, 12], min: 0, max: 12, step: 2 }
])(`exports recomputed ranges with SDK=${sdk}: $declared $range with $saved`, async ({ declared, range, saved, initial, min, max, step }) => {
  const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const source = `size=${JSON.stringify(declared)}; // ${range}\necho(size);\n`;
  const presets = JSON.stringify({ parameterSets: { Saved: { size: saved } } });
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
    await writeFuseFile(fs, "/presets.json", new TextEncoder().encode(presets));
    const result = await createOpenScadCommand(sdk ? { parameterFile: "presets.json", parameterSet: "Saved" } : {}).execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.param", ...(sdk ? [] : ["-p", "presets.json", "-P", "Saved"])]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = errors.map(bytes => new TextDecoder().decode(bytes)).join("");
    expect(result.exitCode, stderr).toBe(0);
    expect(output).toEqual([]);
    expect(stderr.split("\n").filter(line => line.startsWith("ECHO:"))).toEqual([
      `ECHO: ${Array.isArray(initial) ? `[${initial.join(", ")}]` : initial}`
    ]);
    expect(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/out.param")))).toEqual({ title: "main", parameters: [
      { name: "size", group: "Parameters", type: "number", initial, min, max, step }
    ] });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/presets.json"))).toBe(presets);
  } finally { await fs.destroy(); }
});
