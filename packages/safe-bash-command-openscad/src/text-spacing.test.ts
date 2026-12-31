import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource, writeFuseFile } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

test.each([[0, "ECHO: [0, 0]\n"], [2, "ECHO: [34.9936, 0]\n"]] as const)("exports native kerned text metrics at spacing %s", async (spacing, expected) => {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = new TextEncoder().encode(`echo(textmetrics("AV",size=10,font="Liberation Sans:style=Regular",spacing=${spacing}).advance);`);
    await writeFuseFile(fs, "/main.scad", source);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createOpenScadCommand().execute({
      command: "openscad", args: createCommandArguments(["main.scad", "-o", "out.echo"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout.push(bytes); } },
      stderr: { async write(bytes) { stderr.push(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.echo"))).toBe(expected);
    expect(await readFuseFile(fs, "/main.scad")).toEqual(source);
  } finally {
    await fs.destroy();
  }
});
