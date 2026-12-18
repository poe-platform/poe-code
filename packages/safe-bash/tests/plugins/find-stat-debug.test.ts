import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find combines tree and virtual stat diagnostics through the shell", async t => {
  const fs = await fixture({ a: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -D tree,stat a -maxdepth 0 -print");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n");
  assert.ok(result.stderr.startsWith("find: virtual expression tree"));
  assert.ok(result.stderr.endsWith('find: virtual lstat "a"\n'));
});
