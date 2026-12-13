import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, readFuseFile } from "@poe-platform/safe-fs/core";
import { openTaskList } from "@poe-code/task-list-rust";

for (const type of ["markdown-dir", "yaml-file"]) {
  test(`${type} tasks share the caller's public SafeFS runtime`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await assert.rejects(openTaskList({ type, path: "/invalid\0", create: true, fs }),
      error => error.constructor === FsError && error.code === "EINVAL");

    const path = type === "yaml-file" ? "/tasks.yaml" : "/tasks";
    const store = await openTaskList({ type, path, create: true, fs });
    let filename = path;
    try {
      await store.list("work").create({ id: "ship", name: "Ship release" });
      const task = await store.list("work").get("ship");
      assert.equal(task.name, "Ship release");
      filename = task.sourcePath ?? path;
    } finally {
      await store.close();
    }
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, filename)).includes("Ship release"));
  });
}
