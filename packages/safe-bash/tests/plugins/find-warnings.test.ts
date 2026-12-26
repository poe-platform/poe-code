import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find applies positional warning controls and keeps format diagnostics", async t => {
  const fs = await fixture({ a: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find a -warn -name x/y -nowarn -depth && find a -nowarn -print && find a -nowarn -printf '%q'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\n%q");
  assert.match(result.stderr, /warning:.*-name.*basenames/);
  assert.match(result.stderr, /warning: unrecognized format directive `%q'/);
  assert.equal(result.stderr.split("\n").filter(Boolean).length, 2);
});
