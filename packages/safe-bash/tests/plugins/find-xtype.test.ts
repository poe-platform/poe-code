import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find tests symlink types with the opposite follow policy", async t => {
  const fs = await fixture({ target: "contents" });
  await symlinkFusePath(fs, "target", "/work/link");
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const command of ["find -P link -xtype f", "find -L link -xtype l"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "link\n");
  }
});
