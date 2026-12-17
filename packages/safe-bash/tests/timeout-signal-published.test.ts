import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { timeoutCommands } from "../src/commands/timeout/index.js";

test("bundled timeout refuses unsupported signal modes before child effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(timeoutCommands());
  let launches = 0;
  shell.commands.register({ name: "child", async execute(context) {
    launches++;
    await context.stdout.write(new TextEncoder().encode("completed\n"));
    return { exitCode: 7 };
  } });
  try {
    for (const flags of ["--signal=USR1", "--foreground"]) {
      const result = await shell.exec(`timeout ${flags} 1 child`);
      assert.equal(result.exitCode, 125);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "timeout: signal delivery and foreground control are unavailable on this host\n");
    }
    assert.equal(launches, 0);
    const ordinary = await shell.exec("timeout 1 child");
    assert.equal(ordinary.exitCode, 7);
    assert.equal(ordinary.stdout, "completed\n");
    assert.equal(ordinary.stderr, "");
    assert.equal(launches, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
