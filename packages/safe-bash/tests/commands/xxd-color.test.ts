import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("published xxd colors binary digits when forced and keeps captured output plain by default", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/", env: { NO_COLOR: "1" } }).use(xxdCommands());
  try {
    const colored = await shell.exec("xxd -b -c1 -Ralways", { stdin: "A" });
    assert.equal(colored.exitCode, 0);
    assert.equal(colored.stderr, "");
    assert.equal(colored.stdout, "00000000: \x1b[1;32m01000001\x1b[0m  \x1b[1;32mA\x1b[0m\n");
    const plain = await shell.exec("xxd -b -c1", { stdin: "A" });
    assert.equal(plain.exitCode, 0);
    assert.equal(plain.stderr, "");
    assert.equal(plain.stdout, "00000000: 01000001  A\n");
  } finally {
    await shell.dispose();
  }
});
