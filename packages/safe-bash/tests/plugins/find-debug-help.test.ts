import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find explains diagnostic modes without traversing missing roots", async t => {
  const shell = new Shell({ fs: await fixture({}), cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find -D help /missing -newer /reference");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("help  Show this help without accessing the filesystem."));
  assert.ok(result.stdout.includes("tree  Print the expression tree to stderr"));
  assert.equal((await shell.exec("find -D unknown")).exitCode, 2);
});
