import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { svgoCommands } from "../../src/commands/svgo/index.js";

test("published svgo preserves grouped switch alternatives through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(svgoCommands());
  t.after(() => shell.dispose());
  const source = '<svg><switch><g><circle r="5"/><circle cx="20" r="5"/></g></switch></svg>';
  const result = await shell.exec("svgo --multipass", { stdin: source });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, source);
});
