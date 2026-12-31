import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

// Recorded OpenSCAD 2026.11-RC1 exports and echoes; no native executable is used here.
for (const sdk of [false, true]) for (const hard of [false, true]) for (const preset of ["none", "missing", "saved"]) test.each([
  { declared: -2, saved: 4, echo: "-2", savedEcho: "4" },
  { declared: [-2, 3], saved: [4, 5], echo: "[-2, 3]", savedEcho: "[4, 5]" },
  { declared: 2, saved: 4, echo: "2", savedEcho: "4" }
])(`exports upper-only defaults with SDK=${sdk}, hardwarnings=${hard}, preset=${preset}: $declared`, async ({ declared, saved, echo, savedEcho }) => {
  const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [], errors: Uint8Array[] = [];
  const source = `size=${JSON.stringify(declared)}; // [10]\necho(size);\n`;
  const presets = JSON.stringify({ parameterSets: { Saved: preset === "missing" ? {} : { size: JSON.stringify(saved) } } });
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(source));
    await writeFuseFile(fs, "/presets.json", new TextEncoder().encode(presets));
    const result = await createOpenScadCommand(sdk && preset !== "none" ? { parameterFile: "presets.json", parameterSet: "Saved" } : {}).execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.param",
        ...hard ? ["--hardwarnings"] : [], ...!sdk && preset !== "none" ? ["-p", "presets.json", "-P", "Saved"] : []]).args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = errors.map(bytes => new TextDecoder().decode(bytes)).join("");
    expect(result.exitCode, stderr).toBe(0);
    expect(output).toEqual([]);
    expect(stderr).toBe(`ECHO: ${preset === "saved" ? savedEcho : echo}\n`);
    expect(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/out.param")))).toEqual({ title: "main", parameters: [
      { name: "size", group: "Parameters", type: "number", initial: preset === "saved" ? saved : declared, min: 0, max: 10, step: 1 }
    ] });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(source);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/presets.json"))).toBe(presets);
  } finally { await fs.destroy(); }
});
