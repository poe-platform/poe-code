import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";
import native from "./dropdown.native.json" with { type: "json" };

const cases = native.groups.flatMap(group => group.cases.map(row => ({ source: group.source, ...row })));

for (const route of ["cli", "sdk"]) {
  test.each(cases)(`${route} preserves native preset choice types: $source saved=$saved`, async row => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const source = new TextEncoder().encode(row.source);
    const parameters = new TextEncoder().encode(JSON.stringify({ parameterSets: { Saved: { a: row.saved } } }));
    try {
      await writeFuseFile(fs, "/model.scad", source);
      await writeFuseFile(fs, "/params.json", parameters);
      const command = createOpenScadCommand(route === "sdk" ? { parameterFile: "params.json", parameterSet: "Saved" } : {});
      const result = await command.execute({
        command: "openscad", args: createCommandArguments(["model.scad", "-o", "out.echo", ...route === "cli" ? ["-p", "params.json", "-P", "Saved"] : []]).args,
        fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }
      });
      expect(result.exitCode).toBe(0);
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([]);
      expect(new TextDecoder().decode(await readFuseFile(fs, "/out.echo"))).toBe(row.output);
      expect(await readFuseFile(fs, "/model.scad")).toEqual(source);
      expect(await readFuseFile(fs, "/params.json")).toEqual(parameters);
    } finally { await fs.destroy(); }
  });
}
