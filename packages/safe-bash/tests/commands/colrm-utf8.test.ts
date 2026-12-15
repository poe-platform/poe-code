import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colrmCommands } from "../../src/commands/colrm/index.js";

test("bundled colrm retains output before malformed UTF-8", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colrmCommands());
  t.after(() => shell.dispose());
  const failed = await shell.exec("colrm 2", { stdin: Uint8Array.of(0x61, 0x62, 0xff, 0x0a) });
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.stdout, "a");
  assert.ok(failed.stderr.startsWith("colrm: "));
  const valid = await shell.exec("colrm 2 4", { stdin: "aé界z\n" });
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "az\n");
  assert.equal(valid.stderr, "");
});
