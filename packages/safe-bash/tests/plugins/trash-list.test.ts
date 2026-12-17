import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trashCommands } from "../../src/commands/trash/index.js";

test("published trash-list prints date/time and path through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(trashCommands({
    backend: {
      async list() { return [{ item: "backend-id", path: "/draft notes.txt", deletionDate: "2008-06-23T21:57:26" }]; },
      async put() { assert.fail("listing must not trash files"); },
      async restore() { assert.fail("listing must not restore files"); },
    },
  }));
  t.after(() => shell.dispose());
  const result = await shell.exec("trash-list");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2008-06-23 21:57:26 /draft notes.txt\n", ""]);
});
