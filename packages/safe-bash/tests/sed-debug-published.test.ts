import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed displays a newline escape once in debug regexes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  try {
    const result = await shell.exec("sed --debug 'N;s/\\n/:/'", { stdin: "aa\nb\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(result.stdout.startsWith("SED PROGRAM:\n  N\n  s/\\n/:/\n"));
    assert.ok(result.stdout.includes("COMMAND: s/\\n/:/\n"));
    assert.ok(result.stdout.endsWith("END-OF-CYCLE:\naa:b\n"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
