import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find accepts O0 and preserves lazy shell action output", async t => {
  const fs = await fixture({ a: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -O0 a -false -a -printf skipped -o '(' -printf first: , -print ')'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first:a\n");
});
