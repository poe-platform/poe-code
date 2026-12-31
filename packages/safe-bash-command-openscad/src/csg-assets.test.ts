import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, mkdirFusePath, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

const assets = [
  { operation: "import", name: "unit.off", data: "OFF\n8 6 0\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1\n4 0 1 3 2\n4 0 2 6 4\n4 0 4 5 1\n4 1 5 7 3\n4 2 3 7 6\n4 4 6 7 5\n" },
  { operation: "surface", name: "heights.dat", data: "0 1 0\n1 2 1\n0 1 0\n" }
];

// Recorded native 2026.11-RC1: all originals and adjacent CSG roundtrips
// succeed; moved outputs fail. 2021.01 agrees for direct/use/nested-use,
// but its include originals already fail before export.
for (const mode of ["direct", "include", "use", "nested-use"]) {
  test.each(assets)(`CLI ${mode} preserves $operation assets in evaluated CSG`, async ({ operation, name, data }) => {
    const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder(), decoder = new TextDecoder();
    const directory = mode === "direct" ? "" : mode === "nested-use" ? "lib/nested/" : "lib/";
    const call = `${operation}("assets/${name}");`;
    const source = mode === "direct" ? call : mode === "include" ? `include <${directory}part.scad>` : `use <${directory}part.scad> part();`;
    const inputs = new Map([["/models/main.scad", source], [`/models/${directory}assets/${name}`, data]]);
    if (mode !== "direct") inputs.set(`/models/${directory}part.scad`, mode === "include" ? call : `module part(){${call}}`);
    const command = createOpenScadCommand();
    const run = async (args: string[]) => {
      let stderr = "";
      const result = await command.execute({ command: "openscad", args: createCommandArguments(args).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { throw new Error("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += decoder.decode(bytes); } } });
      return { ...result, stderr };
    };
    try {
      await mkdirFusePath(fs, `/models/${directory}assets`, { recursive: true });
      await mkdirFusePath(fs, "/exports");
      // Export succeeds before the asset even exists: no eager geometry reads.
      for (const [path, text] of inputs) if (path.endsWith(".scad")) await writeFuseFile(fs, path, encoder.encode(text));
      expect(await run(["models/main.scad", "-o", "models/model.csg", "-o", "exports/model.csg"])).toEqual({ exitCode: 0, stderr: "" });
      const csg = decoder.decode(await readFuseFile(fs, "/models/model.csg"));
      expect(csg).toContain(`file = "${directory}assets/${name}"`);
      expect(decoder.decode(await readFuseFile(fs, "/exports/model.csg"))).toBe(csg);
      await writeFuseFile(fs, `/models/${directory}assets/${name}`, encoder.encode(data));
      expect(await run(["models/main.scad", "-o", "original.off"])).toEqual({ exitCode: 0, stderr: "" });
      expect(await run(["models/model.csg", "-o", "roundtrip.off"])).toEqual({ exitCode: 0, stderr: "" });
      expect(await readFuseFile(fs, "/roundtrip.off")).toEqual(await readFuseFile(fs, "/original.off"));
      const moved = await run(["exports/model.csg", "-o", "moved.off"]);
      expect(moved.exitCode).toBe(1);
      expect(moved.stderr).toContain(`/exports/${directory}assets/${name}`);
      for (const [path, text] of inputs) expect(decoder.decode(await readFuseFile(fs, path))).toBe(text);
    } finally { await fs.destroy(); }
  });
}
