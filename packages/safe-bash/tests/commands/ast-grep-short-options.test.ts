import test from "node:test";
import assert from "node:assert/strict";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { astGrepCommands } from "../../src/commands/ast-grep/index.js";

test("bundled ast-grep accepts attached short values through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(astGrepCommands());
  try {
    const separate = await shell.exec("ast-grep --stdin -l ts -p x --json=compact", { stdin: "x" });
    assert.equal(separate.exitCode, 0, separate.stderr);
    for (const command of ["ast-grep", "sg"]) {
      const attached = await shell.exec(`${command} --stdin -lts -px --json=compact`, { stdin: "x" });
      assert.equal(attached.exitCode, 0, attached.stderr);
      assert.equal(attached.stderr, "");
      assert.equal(attached.stdout, separate.stdout);
      assert.equal(JSON.parse(attached.stdout)[0].text, "x");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
