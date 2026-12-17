import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { trashCommands } from "../../src/commands/trash/index.js";

test("bundled trash restores selected path candidates through shell stdin", async context => {
  const restored: string[] = [];
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(trashCommands({ backend: {
    async put() { assert.fail("unexpected put"); },
    async list() { return [
      { item: "second", path: "/drafts/b", deletionDate: "2026-12-02" },
      { item: "first", path: "/drafts/a", deletionDate: "2026-12-01" },
      { item: "other", path: "/elsewhere", deletionDate: "2026-12-01" },
    ]; },
    async restore(item) { restored.push(item); },
  } }));
  context.after(() => shell.dispose());
  const result = await shell.exec("trash-restore --sort=path /drafts", { stdin: "0-1\n" });
  assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
  assert.equal(result.stdout, "   0 2026-12-01 /drafts/a\n   1 2026-12-02 /drafts/b\nWhat file to restore [0..1]: ");
  assert.deepEqual(restored, ["first", "second"]);
  const direct = await shell.exec("trash-restore first");
  assert.deepEqual([direct.exitCode, direct.stdout, direct.stderr], [0, "", ""]);
  assert.deepEqual(restored, ["first", "second", "first"]);
});
