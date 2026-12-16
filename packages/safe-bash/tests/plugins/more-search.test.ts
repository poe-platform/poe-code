import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, moreCommands } from "../../src/index.js";

test("published more uses basic startup search and reports a missing pattern", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(moreCommands());
  t.after(() => shell.dispose());
  const match = await shell.exec("more '+/^a+b$'", { stdin: "aaab\na+b\ntail\n" });
  assert.equal(match.stdout, "a+b\ntail\n");
  assert.equal(match.stderr, "");
  assert.equal(match.exitCode, 0);
  const missing = await shell.exec("more '+/^a+b$'", { stdin: "aaab\ntail\n" });
  assert.equal(missing.stdout, "aaab\ntail\n");
  assert.equal(missing.stderr, "more: Pattern not found\n");
  assert.equal(missing.exitCode, 1);
});
