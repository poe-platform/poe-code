import assert from "node:assert/strict";
import test from "node:test";
import { xanCommands } from "../../src/commands/xan/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled xan shares expressions across filtering, slicing and projection", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xanCommands());
  t.after(() => shell.dispose());
  const filtered = await shell.exec('xan filter \'abs(score) > threshold and name in ["alice", "bob"]\'', {
    stdin: "name,score,threshold\nalice,-3,2\nbob,1,2\ncarol,4,2\n",
  });
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.equal(filtered.stderr, "");
  assert.equal(filtered.stdout, "name,score,threshold\nalice,-3,2\n");
  const sliced = await shell.exec('xan slice -S \'score == "2"\'', { stdin: "score\n1\n02\n3\n" });
  assert.equal(sliced.exitCode, 0, sliced.stderr);
  assert.equal(sliced.stderr, "");
  assert.equal(sliced.stdout, "score\n02\n3\n");
  const projected = await shell.exec('xan select -n -e \'col(0) > col(1), abs(col(0))\'', { stdin: "-3,2\n4,2\n" });
  assert.equal(projected.exitCode, 0, projected.stderr);
  assert.equal(projected.stderr, "");
  assert.equal(projected.stdout, "false,3\ntrue,4\n");
});
