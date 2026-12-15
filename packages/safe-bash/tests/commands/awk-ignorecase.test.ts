import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk honors IGNORECASE through the shell without leaking it between invocations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`awk -v IGNORECASE=1 'BEGIN { print ("A"~/a/),("A"=="a"); print gensub(/a/,"x","g","AbA") > "/result" }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1 1\n");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "xbx\n");
    const sensitive = await shell.exec(`awk 'BEGIN { print ("A"~/a/),("A"=="a") }'`);
    assert.equal(sensitive.exitCode, 0, sensitive.stderr);
    assert.equal(sensitive.stdout, "0 0\n");
    assert.equal(sensitive.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
