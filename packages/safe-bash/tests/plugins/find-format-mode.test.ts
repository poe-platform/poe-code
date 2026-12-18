import assert from "node:assert/strict";
import test from "node:test";
import { setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints octal and symbolic permissions", async t => {
  const fs = await fixture({ a: "" });
  await setattrFusePath(fs, "/work/a", { mode: 0o640 });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find a -printf '%m %M %#m %p\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "640 -rw-r----- 0640 a\n");
});
