import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find applies printf width and byte precision", async t => {
  const fs = await fixture({ alpha: "contents" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find alpha -printf '[%-10.3p][%10.3p][%05d]\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[alp       ][       alp][00000]\n");
});
