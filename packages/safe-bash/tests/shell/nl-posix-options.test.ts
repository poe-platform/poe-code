import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";

test("bundled nl stops at the first operand only when POSIXLY_CORRECT is set", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: {} }).use(nlCommands());
  try {
    const posix = await shell.exec("POSIXLY_CORRECT= nl -w1 -s'|' - -ba", { stdin: "A\n\n" });
    assert.equal(posix.exitCode, 1);
    assert.equal(posix.stdout, "1|A\n  \n");
    assert.ok(posix.stderr.includes("-ba"), posix.stderr);
    const normal = await shell.exec("nl -w1 -s'|' - -ba", { stdin: "A\n\n" });
    assert.equal(normal.exitCode, 0, normal.stderr);
    assert.equal(normal.stderr, "");
    assert.equal(normal.stdout, "1|A\n2|\n");
  } finally { await shell.dispose(); }
});
