import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints unknown printf directives beside percent and path fields", async t => {
  const fs = await fixture({ a: "", b: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find a b -printf '%q%%%p'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "%q%a%q%b");
  assert.equal(result.stderr, "find: warning: unrecognized format directive `%q'\n");
});
