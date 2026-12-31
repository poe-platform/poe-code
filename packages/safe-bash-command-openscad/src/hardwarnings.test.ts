import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";
import native from "./hardwarnings.native.json" with { type: "json" };

// ECHO sequences, statuses and output presence agree in both recorded native versions.
// Trace records and geometry statistics differ and are deliberately not compared.
for (const quiet of [false, true]) test.each(native.cases)(`matches native $id (quiet=${quiet})`, async row => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode(row.source));
    const result = await createOpenScadCommand().execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", ...row.hard ? ["--hardwarnings"] : [], ...quiet ? ["--quiet"] : []]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
    expect(result.exitCode).toBe(row.exitCode);
    expect(stdout).toEqual([]);
    expect(diagnostics.split("\n").filter(line => line.startsWith("ECHO:"))).toEqual(quiet ? [] : row.echoes);
    if (quiet) expect(diagnostics).toBe("");
    else if (row.exitCode === 1) {
      expect(diagnostics.match(/WARNING:/g)).toHaveLength(1);
      expect(diagnostics).toContain("stopped because --hardwarnings is enabled");
      if (row.echoes.length) expect(diagnostics.indexOf(row.echoes[0]!)).toBeLessThan(diagnostics.indexOf("WARNING:"));
    }
    if (row.outputExists) expect(new TextDecoder().decode(await readFuseFile(fs, "/out.off"))).toMatch(/^OFF\s/);
    else await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
    expect(new TextDecoder().decode(await readFuseFile(fs, "/main.scad"))).toBe(row.source);
  } finally { await fs.destroy(); }
});

test("stops evaluation itself before a later assertion", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/main.scad", new TextEncoder().encode('echo("BEFORE"); echo(missing); assert(false, "AFTER"); cube(1);'));
    const result = await createOpenScadCommand().execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.off", "--hardwarnings"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    const diagnostics = new TextDecoder().decode(new Uint8Array(stderr.flatMap(bytes => [...bytes])));
    expect(result.exitCode).toBe(1);
    expect(diagnostics).toContain('ECHO: "BEFORE"\nWARNING:');
    expect(diagnostics).toContain("stopped because --hardwarnings is enabled");
    expect(diagnostics).not.toContain("AFTER");
    await expect(readFuseFile(fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); }
});
