import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { evalSyncFile, fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file preserves BOM-prefixed filename lists through shell fallback", async t => {
  const files: Record<string, string> = {
    names: "\uFEFFinput\n",
    input: "hello\n",
    "\uFEFFinput": '{ "x": 1 }',
  };
  const reads: string[] = [];
  assert.equal(evalSyncFile(undefined, ["-f", "names"], name => {
    reads.push(name);
    return Buffer.from(files[name]!);
  }, () => assert.fail("must not look up targets before fallback")), undefined);
  assert.deepEqual(reads, ["names"]);
  const shell = new Shell({ fs: await fixture(files), cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file -f names");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "\\357\\273\\277input: JSON text data\n");
});
