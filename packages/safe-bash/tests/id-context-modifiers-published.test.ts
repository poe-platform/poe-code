import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, idCommands } from "../src/index.js";

test("bundled id ignores name and real modifiers for configured context output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(idCommands({ context: "test_context" }));
  try {
    const result = await shell.exec("id -Znr && id --context --name --real --zero");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "test_context\ntest_context\0");
    assert.equal(result.stderr, "");
    const invalid = await shell.exec("id -Zg");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, 'id: cannot print "only" of more than one choice\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled id reports virtual context availability and honors POSIXLY_CORRECT", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(idCommands());
  try {
    const unavailable = await shell.exec("unset SELINUX_CONTEXT; id -Z");
    assert.equal(unavailable.exitCode, 1);
    assert.equal(unavailable.stdout, "");
    assert.equal(unavailable.stderr, "id: can't get process context\n");
    const configured = await shell.exec(
      "unset POSIXLY_CORRECT; SELINUX_CONTEXT=test_context id && SELINUX_CONTEXT=test_context POSIXLY_CORRECT= id",
    );
    assert.equal(configured.exitCode, 0, configured.stderr);
    assert.equal(configured.stdout,
      "uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox) context=test_context\n" +
      "uid=1000(sandbox) gid=1000(sandbox) groups=1000(sandbox)\n");
    assert.equal(configured.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
