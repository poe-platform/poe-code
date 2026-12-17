import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

test("published ssconvert honors the shell's UTF-8 locale and LC_ALL override", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ssconvertCommands());
  try {
    await writeFuseFile(fs, "/in.csv", new TextEncoder().encode("Name\nold\n"));
    const help = await shell.exec("LANG=pl_PL.UTF-8 ssconvert --help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.includes("Usage:"));
    const result = await shell.exec("LANG=pl_PL.UTF-8 ssconvert --set 'A1=Łódź' /in.csv /out.csv");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.csv")), "Łódź\nold\n");
    const ascii = await shell.exec("LANG=pl_PL.UTF-8 LC_ALL=C ssconvert --set 'A1=Łódź' /in.csv /refused.csv");
    assert.equal(ascii.exitCode, 1);
    assert.ok(ascii.stderr.includes("Invalid byte sequence in conversion input"));
    assert.equal(ascii.stdout, "");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["in.csv", "out.csv"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.csv")), "Name\nold\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
