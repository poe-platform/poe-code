import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";
import native from "./unknown-functions.native.json" with { type: "json" };

// Both native versions agree on function warnings, echo ordering, exit status
// and output presence. Ordinary variable quote spelling follows 2026.11-RC1.
for (const hard of [false, true]) test.each(native.cases)(`matches recorded native $name (hard=${hard})`, async row => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(row.source));
    const result = await createOpenScadCommand().execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", ...hard ? ["--hardwarnings"] : []]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
    const firstWarning = row.records.findIndex(record => !record.startsWith("ECHO:"));
    const stopped = hard && firstWarning !== -1;
    expect(result.exitCode).toBe(stopped ? 1 : 0);
    expect(stdout).toEqual([]);
    expect(diagnostics.split("\n").filter(line => /^(ECHO|WARNING):/.test(line))
      .map(line => line.replace(/^WARNING: /, "").replace(/ in file .*$/, "")))
      .toEqual(stopped ? row.records.slice(0, firstWarning + 1) : row.records);
    if (stopped) {
      expect(diagnostics).toContain("stopped because --hardwarnings is enabled");
      await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
    } else expect(new TextDecoder().decode(await readFuseFile(fs, "/out.off"))).toMatch(/^OFF\s/);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(row.source);
  } finally { await fs.destroy(); }
});
