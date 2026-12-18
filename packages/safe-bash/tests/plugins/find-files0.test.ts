import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find reads NUL-separated roots from virtual stdin and files", async t => {
  const fs = await fixture({ "a\nline": "contents", roots: "a\nline\0", empty: "" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const command of ["find -files0-from roots -maxdepth 0 -print0", "find -files0-from - -maxdepth 0 -print0 < roots"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a\nline\0");
  }
  const empty = await shell.exec("find -files0-from empty");
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
});
