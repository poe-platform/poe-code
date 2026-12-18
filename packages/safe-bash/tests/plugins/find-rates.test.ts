import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find reports rates without changing shell output", async t => {
  const fs = await fixture({ a: "", b: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -D rates a b -name a -o -false");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n");
  assert.equal(result.stderr, 'find: predicate success rates\n["-name","a"]: successes=1 failures=1\n["-false"]: successes=0 failures=1\n');
});
