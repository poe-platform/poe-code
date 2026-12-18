import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df fails without a usage table when its backend exceeds a quota", async t => {
  const fs = createMemoryFuseFileSystem();
  fs.readdir = async () => { throw new FsError("EFBIG", { message: "directory quota exceeded" }); };
  const shell = new Shell({ fs }).use(dfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("df");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /directory quota exceeded/);
});
