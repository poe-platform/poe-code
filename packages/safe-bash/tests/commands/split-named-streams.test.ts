import test from "node:test";
import assert from "node:assert/strict";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { splitCommands } from "../../src/commands/split/index.js";

test("split accepts virtual devices through the shell plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(splitCommands());
  try {
    const empty = await shell.exec("split /dev/null");
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, "");
    assert.ok(fs.symlink);
    await fs.symlink(fs.root, Buffer.from("xaa"), Buffer.from("/dev/null"));
    const sink = await shell.exec("split -b2", { stdin: "ab" });
    assert.equal(sink.exitCode, 0, sink.stderr);
    assert.equal(sink.stdout, "");
    assert.equal(sink.stderr, "");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => [Buffer.from(entry.name).toString(), entry.type]), [["xaa", "symlink"]]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
