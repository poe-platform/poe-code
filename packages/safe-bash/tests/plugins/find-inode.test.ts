import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find selects display inode numbers exactly and by range", async t => {
  const fs = await fixture({ file: "contents" });
  const inode = (await statFusePath(fs, "/work/file")).ino!;
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const operand of [String(inode), `+${inode - 1n}`, `-${inode + 1n}`]) {
    const result = await shell.exec(`find file -inum ${operand}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "file\n");
  }
});
