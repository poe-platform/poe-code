import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { evalSyncFile, fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file keeps filename-list separators in sync evaluation and shell fallback", async t => {
  const files: Record<string, string> = { names: "input\n", input: "hello\n" };
  assert.equal(evalSyncFile(undefined, ["-f", "names", "-F="], name =>
    Buffer.from(files[name]!), () => "file"), "input: ASCII text\n");
  const fs = await fixture(files);
  const shell = new Shell({ fs, cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file -f names --separator = input");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "input: ASCII text\ninput= ASCII text\n");
});
