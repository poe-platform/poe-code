import assert from "node:assert/strict";
import {
  createMemoryFuseFileSystem,
  FsError,
  readFuseFile,
  removeFusePath,
  renameFusePath,
  toByteSource,
  writeFuseFile
} from "@poe-platform/safe-fs/core";

const fs = createMemoryFuseFileSystem();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
try {
  await writeFuseFile(fs, "/file", encoder.encode("original"));
  const original = await fs.lookup(fs.root, encoder.encode("file"));
  try {
    assert.ok(original.attr.revision, "Published FUSE entries need revisions");
    assert.ok(fs.publish && fs.openSnapshot && fs.write, "Missing published FUSE capabilities");
    const handle = await fs.open(original.ino, { access: "readwrite" });
    try {
      const snapshot = await fs.openSnapshot(original.ino);
      try {
        const published = await fs.publish(fs.root, encoder.encode("file"), (async function* () {
          yield encoder.encode("published ");
          assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "original",
            "FUSE publication exposed partial contents");
          yield encoder.encode("contents");
        })(), {
          expected: original.attr.revision,
          backup: { parent: fs.root, name: encoder.encode("history"), expected: null }
        });
        try {
          assert.notEqual(published.ino, original.ino, "FUSE publication must replace the inode");
          assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents");
          assert.equal(await fs.write(original.ino, handle, 0n, encoder.encode("modified")), 8);
          assert.equal(decoder.decode(await fs.read(original.ino, handle, 0n, 64)), "modified",
            "FUSE retained handle must remain writable after replacement");
          assert.equal(decoder.decode(await fs.read(original.ino, snapshot, 0n, 64)), "original",
            "FUSE snapshot changed through a retained handle");
          assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
            "FUSE history changed through a retained handle");
          await assert.rejects(fs.publish(fs.root, encoder.encode("file"), toByteSource(encoder.encode("stale")), {
            expected: original.attr.revision
          }), error => error instanceof FsError && error.code === "EAGAIN", "Stale FUSE publication must reject");

          const failure = new Error("published consumer stream failed");
          await assert.rejects(fs.publish(fs.root, encoder.encode("file"), (async function* () {
            yield encoder.encode("partial");
            throw failure;
          })(), { expected: published.attr.revision }), error => error === failure,
          "FUSE publication must preserve producer errors");
          assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents",
            "Failed FUSE publication changed committed contents");
          assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
            "Failed FUSE publication changed history");
        } finally {
          await fs.forget(published.ino, 1);
        }
      } finally {
        await fs.release(original.ino, snapshot);
      }
    } finally {
      await fs.release(original.ino, handle);
    }
  } finally {
    await fs.forget(original.ino, 1);
  }

  const directory = await fs.opendir(fs.root);
  try {
    const first = await fs.readdir(fs.root, directory, 0n, 1);
    assert.equal(first.entries.length, 1, "FUSE directory page size");
    assert.equal(first.eof, false, "FUSE directory ended before its second entry");
    const cookie = first.entries[0].nextOffset;
    assert.notEqual(cookie, 0n, "FUSE directory cookie must advance");
    const second = await fs.readdir(fs.root, directory, cookie, 1);
    assert.equal(second.entries.length, 1, "FUSE directory continuation page size");
    assert.deepEqual([first, second].map(page => decoder.decode(page.entries[0].name)).sort(), ["file", "history"],
      "FUSE directory cookies lost or repeated entries");
    assert.deepEqual(await fs.readdir(fs.root, directory, cookie, 1), second, "FUSE directory cookie replay");
    assert.deepEqual(await fs.readdir(fs.root, directory, 0n, 1), first, "FUSE directory rewind");
    assert.deepEqual(await fs.readdir(fs.root, directory, second.entries[0].nextOffset, 1), { entries: [], eof: true },
      "FUSE directory EOF");
  } finally {
    await fs.releasedir(fs.root, directory);
  }
  await assert.rejects(fs.readdir(fs.root, directory, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Released FUSE directory handle must reject");

  const retained = await fs.lookup(fs.root, encoder.encode("file"));
  try {
    const handle = await fs.open(retained.ino, { access: "read" });
    try {
      await renameFusePath(fs, "/file", "/renamed");
      await removeFusePath(fs, "/renamed");
      await writeFuseFile(fs, "/file", encoder.encode("replacement"));
      assert.equal(decoder.decode(await fs.read(retained.ino, handle, 0n, 64)), "published contents",
        "FUSE retained handle lost bytes after rename, unlink and path reuse");
    } finally {
      await fs.release(retained.ino, handle);
    }
    await assert.rejects(fs.read(retained.ino, handle, 0n, 1),
      error => error instanceof FsError && error.code === "EBADF", "Released FUSE file handle must reject");
  } finally {
    await fs.forget(retained.ino, 1);
  }
  for (const filename of ["/file", "/history"]) await removeFusePath(fs, filename);
  for (const filename of ["/file", "/history", "/renamed"]) {
    await assert.rejects(readFuseFile(fs, filename), error => error instanceof FsError && error.code === "ENOENT",
      "Removed FUSE path still exists: " + filename);
  }
} finally {
  await fs.destroy();
}
