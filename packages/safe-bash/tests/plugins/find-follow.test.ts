import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find follows root and nested links while retaining positional reference identity", async t => {
  const fs = await fixture({ "tree/file": "contents" });
  await symlinkFusePath(fs, "tree", "/work/link");
  await symlinkFusePath(fs, "file", "/work/tree/nested");
  await symlinkFusePath(fs, "tree/file", "/work/reference");
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find link -type f ! -samefile reference -follow -samefile reference");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "link/file\nlink/nested\n");
});
