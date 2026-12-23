import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find preserves unknown printf directives and warns", async t => {
  const fs = await fixture({ "album/mix.wav": "abcde" });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find album/mix.wav -printf '%q%%%p|%10q|%-8.2Q'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "%q%album/mix.wav|%10q|%-8.2Q");
  assert.equal(result.stderr,
    "find: warning: unrecognized format directive `%q'\n" +
    "find: warning: unrecognized format directive `%q'\n" +
    "find: warning: unrecognized format directive `%Q'\n");
});
