import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find matches hard links and follows reference symlinks", async t => {
  const fs = await fixture({ a: "contents", other: "contents" });
  await linkFusePath(fs, "/work/a", "/work/b");
  await symlinkFusePath(fs, "a", "/work/link");
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -L a b other -samefile link");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\nb\n");
});
