import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createMemoryFuseFileSystem, isFsError, readFuseDirectory, statFusePath,
  symlinkFusePath,
} from "@poe-code/safe-fs";
import { SafeBashE2EHarness, seedFilesOnFs, snapshotFsTree } from "./harness.js";

test("snapshotFsTree leaves a missing root and the supplied filesystem untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const before = await readFuseDirectory(fs, "/");
    assert.deepEqual(await snapshotFsTree(fs, "/missing/nested"), {});
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
    await assert.rejects(statFusePath(fs, "/missing"), error => isFsError(error) && error.code === "ENOENT");
    assert.deepEqual(await snapshotFsTree(fs), {});
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  } finally {
    await fs.destroy();
  }
});

test("snapshotFsTree records files, directories and symlinks without seeding directories", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await seedFilesOnFs(fs, { "/data/nested/note.txt": { content: "hello", mode: 0o640 } });
    await symlinkFusePath(fs, "nested/note.txt", "/data/link");
    const before = await readFuseDirectory(fs, "/");
    const snapshot = await snapshotFsTree(fs, "/data");
    assert.deepEqual(Object.keys(snapshot), ["link", "nested", "nested/note.txt"]);
    assert.equal(snapshot.link.kind, "symlink");
    assert.equal(snapshot.link.target, "nested/note.txt");
    assert.equal(snapshot.nested.kind, "directory");
    assert.deepEqual(snapshot["nested/note.txt"], {
      kind: "file", size: 5, mode: 0o640, text: "hello",
      sha256: createHash("sha256").update("hello").digest("hex"),
    });
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
    const harness = await SafeBashE2EHarness.create({ fs, includeExtendedCommands: false });
    try {
      assert.deepEqual(await harness.snapshotTree("/data"), snapshot);
    } finally {
      await harness.dispose();
    }
  } finally {
    await fs.destroy();
  }
});
