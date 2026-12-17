import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/commands/ssconvert/index.js";

test("published ssconvert evaluates Unicode regex formulas through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ssconvertCommands());
  const input = '"=REGEXREPLACE(""café"",""é"",""X"")"\n';
  try {
    await writeFuseFile(fs, "/in.csv", new TextEncoder().encode(input));
    const result = await shell.exec("ssconvert -I Gnumeric_stf:stf_csvtab /in.csv /out.csv");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.csv")), "cafX\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.csv")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
