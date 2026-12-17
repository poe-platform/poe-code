import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { whoamiCommands } from "../../src/commands/whoami/index.js";

test("whoami preserves unresolved effective UID failures through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(whoamiCommands({ euid: 12345 }));
  t.after(() => shell.dispose());
  const result = await shell.exec("USER=wrong whoami");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "whoami: cannot find name for user ID 12345\n");
  shell.use(whoamiCommands({ euid: 0, replace: true }));
  const known = await shell.exec("USER=wrong whoami");
  assert.equal(known.exitCode, 0);
  assert.equal(known.stdout, "root\n");
  assert.equal(known.stderr, "");
});
