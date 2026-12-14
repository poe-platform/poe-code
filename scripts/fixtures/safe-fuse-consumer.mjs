import assert from "node:assert/strict";
import * as rootExports from "@poe-platform/safe-fs";
import * as coreExports from "@poe-platform/safe-fs/core";
import {
  createMemoryFuseFileSystem,
  FsError,
  mkdirFusePath,
  readFuseFile,
  readFuseFileStream,
  removeFusePath,
  renameFusePath,
  rmdirFusePath,
  symlinkFusePath,
  toByteSource,
  writeFuseFile
} from "@poe-platform/safe-fs/core";

for (const [specifier, exports] of [["@poe-platform/safe-fs", rootExports], ["@poe-platform/safe-fs/core", coreExports]]) {
  for (const name of ["MemoryFileSystem", "RealFileSystem", "S3FileSystem", "WebDavFileSystem",
    "MountFileSystem", "ReadOnlyFileSystem", "OverlayFileSystem", "ObjectAuthority",
    "createHostFileSystem", "scopeFileSystem", "retainFileSystemCleanup", "openFileDescriptor", "compareIdentity", "compareFileVersion"]) {
    assert.equal(name in exports, false, `Legacy filesystem export: ${specifier} ${name}`);
  }
}

const fs = createMemoryFuseFileSystem();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
try {
  await writeFuseFile(fs, "/file", encoder.encode("original"));
  const read = fs.read;
  const release = fs.release;
  let reads = 0;
  let releases = 0;
  fs.read = (...args) => {
    reads++;
    return read.call(fs, ...args);
  };
  fs.release = (...args) => {
    releases++;
    return release.call(fs, ...args);
  };
  const readController = new AbortController();
  const readCanceled = new Error("cancel installed FUSE read");
  const stream = readFuseFileStream(fs, "/file", { chunkSize: 2, signal: readController.signal });
  try {
    assert.equal(reads, 0, "FUSE stream must acquire lazily");
    assert.deepEqual((await stream.next()).value, encoder.encode("or"), "FUSE stream first chunk");
    assert.equal(reads, 1, "FUSE stream must preserve backpressure");
    const beforeRelease = releases;
    readController.abort(readCanceled);
    await assert.rejects(stream.next(), error => error === readCanceled,
      "FUSE stream must preserve cancellation identity");
    assert.equal(reads, 1, "Canceled FUSE stream must not read again");
    assert.equal(releases, beforeRelease + 1, "Canceled FUSE stream must release its handle");
  } finally {
    try {
      await stream.return(undefined);
    } finally {
      fs.read = read;
      fs.release = release;
    }
  }
  const write = fs.write;
  let writes = 0;
  fs.write = async (ino, handle, offset, bytes, options) => {
    // Exercise the public helper against a valid adapter that settles short writes.
    const count = await write.call(fs, ino, handle, offset, bytes.subarray(0, 2), options);
    writes++;
    return count;
  };
  fs.release = (...args) => {
    releases++;
    return release.call(fs, ...args);
  };
  try {
    const beforeRelease = releases;
    await writeFuseFile(fs, "/stream-write", (async function* () {
      yield encoder.encode("first");
      assert.ok(writes > 0, "FUSE streamed write must settle before pulling another chunk");
      yield new Uint8Array();
      yield encoder.encode("next");
    })());
    assert.equal(releases, beforeRelease + 1, "FUSE streamed write must release its handle");
    assert.equal(decoder.decode(await readFuseFile(fs, "/stream-write")), "firstnext",
      "FUSE streamed write lost bytes after short writes");

    writes = 0;
    const controller = new AbortController();
    const canceled = new Error("cancel installed FUSE streamed write");
    let closed = false;
    const beforeCanceledRelease = releases;
    await assert.rejects(writeFuseFile(fs, "/stream-write", (async function* () {
      try {
        yield encoder.encode("first");
        assert.ok(writes > 0, "FUSE streamed write must settle before pulling another chunk");
        controller.abort(canceled);
        yield encoder.encode("unwritten");
      } finally {
        closed = true;
      }
    })(), { signal: controller.signal }), error => error === canceled,
    "FUSE streamed write must preserve cancellation identity");
    assert.ok(closed, "Canceled FUSE streamed write must close its producer");
    assert.equal(releases, beforeCanceledRelease + 1, "Canceled FUSE streamed write must release its handle");
    assert.equal(decoder.decode(await readFuseFile(fs, "/stream-write")), "first",
      "Canceled FUSE streamed write must preserve only the settled prefix");
  } finally {
    fs.write = write;
    fs.release = release;
    await removeFusePath(fs, "/stream-write", { force: true });
  }
  const original = await fs.lookup(fs.root, encoder.encode("file"));
  try {
    assert.ok(original.attr.revision, "Published FUSE entries need revisions");
    assert.ok(fs.publish && fs.openSnapshot && fs.seekEnd && fs.write, "Missing published FUSE capabilities");
    const handle = await fs.open(original.ino, { access: "readwrite" });
    try {
      const foreign = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(foreign, "/file", encoder.encode("other filesystem"));
        const entry = await foreign.lookup(foreign.root, encoder.encode("file"));
        try {
          const ownHandle = await foreign.open(entry.ino, { access: "read" });
          try {
            const directory = await fs.opendir(fs.root);
            try {
              await assert.rejects(foreign.getattr(original.ino),
                error => error instanceof FsError && error.code === "EBADF", "Foreign FUSE inode must reject");
              await assert.rejects(foreign.read(entry.ino, handle, 0n, 64),
                error => error instanceof FsError && error.code === "EBADF", "Foreign FUSE file handle must reject");
              await assert.rejects(foreign.readdir(foreign.root, directory, 0n, 1),
                error => error instanceof FsError && error.code === "EBADF", "Foreign FUSE directory handle must reject");
              assert.equal(decoder.decode(await foreign.read(entry.ino, ownHandle, 0n, 64)), "other filesystem",
                "Foreign FUSE token rejection damaged the receiving filesystem");
              assert.equal(decoder.decode(await fs.read(original.ino, handle, 0n, 64)), "original",
                "Foreign FUSE token rejection damaged the owning filesystem");
              assert.equal(decoder.decode((await fs.readdir(fs.root, directory, 0n, 1)).entries[0].name), "file",
                "Foreign FUSE token rejection damaged the owning directory handle");
            } finally {
              await fs.releasedir(fs.root, directory);
            }
          } finally {
            await foreign.release(entry.ino, ownHandle);
          }
        } finally {
          await foreign.forget(entry.ino, 1);
        }
      } finally {
        await foreign.destroy();
      }
      const snapshot = await fs.openSnapshot(original.ino);
      try {
        const captured = await fs.getattr(original.ino, snapshot);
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
          assert.equal(await fs.write(original.ino, handle, 0n, encoder.encode("modified original")), 17);
          assert.equal(decoder.decode(await fs.read(original.ino, handle, 0n, 64)), "modified original",
            "FUSE retained handle must remain writable after replacement");
          assert.deepEqual(await fs.getattr(original.ino, snapshot), captured,
            "FUSE snapshot metadata changed through a retained handle");
          assert.equal(await fs.seekEnd(original.ino, snapshot), captured.size,
            "FUSE snapshot end position changed through a retained handle");
          await assert.rejects(fs.write(original.ino, snapshot, 0n, encoder.encode("forbidden")),
            error => error instanceof FsError && error.code === "EBADF", "FUSE snapshot must reject writes");
          assert.equal(decoder.decode(await fs.read(original.ino, snapshot, 0n, 64)), "original",
            "FUSE snapshot changed through a retained handle");
          assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
            "FUSE history changed through a retained handle");
          await assert.rejects(fs.publish(fs.root, encoder.encode("file"), toByteSource(encoder.encode("stale")), {
            expected: original.attr.revision
          }), error => error instanceof FsError && error.code === "EAGAIN", "Stale FUSE publication must reject");

          const controller = new AbortController();
          const canceled = new Error("cancel installed FUSE publication");
          let closed = false;
          await assert.rejects(fs.publish(fs.root, encoder.encode("file"), (async function* () {
            try {
              yield encoder.encode("partial");
              controller.abort(canceled);
              yield encoder.encode("canceled");
            } finally {
              closed = true;
            }
          })(), {
            expected: published.attr.revision,
            backup: { parent: fs.root, name: encoder.encode("canceled-history"), expected: null },
            signal: controller.signal
          }), error => error === canceled, "Canceled FUSE publication must preserve cancellation identity");
          assert.ok(closed, "Canceled FUSE publication must close its producer");
          assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents",
            "Canceled FUSE publication changed committed contents");
          assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
            "Canceled FUSE publication changed existing history");
          await assert.rejects(readFuseFile(fs, "/canceled-history"),
            error => error instanceof FsError && error.code === "ENOENT", "Canceled FUSE publication created history");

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

          let competed = false;
          await assert.rejects(fs.publish(fs.root, encoder.encode("file"), (async function* () {
            yield encoder.encode("losing partial");
            await writeFuseFile(fs, "/raced-history", encoder.encode("competing history"));
            competed = true;
            yield encoder.encode(" losing remainder");
          })(), {
            expected: published.attr.revision,
            backup: { parent: fs.root, name: encoder.encode("raced-history"), expected: null }
          }), error => error instanceof FsError && error.code === "EEXIST",
          "FUSE backup race must reject");
          assert.ok(competed, "FUSE backup race did not consume the competing producer");
          assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents",
            "FUSE backup race changed committed contents");
          assert.equal(decoder.decode(await readFuseFile(fs, "/raced-history")), "competing history",
            "FUSE backup race changed competing history");
          assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
            "FUSE backup race changed existing history");
          await removeFusePath(fs, "/raced-history");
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

  await writeFuseFile(fs, "/race-target", encoder.encode("original target"));
  const target = await fs.lookup(fs.root, encoder.encode("race-target"));
  try {
    let competed = false;
    let closed = false;
    await assert.rejects(fs.publish(fs.root, encoder.encode("race-target"), (async function* () {
      try {
        yield encoder.encode("losing partial");
        assert.equal(decoder.decode(await readFuseFile(fs, "/race-target")), "original target",
          "FUSE target race exposed partial contents");
        await writeFuseFile(fs, "/race-target", encoder.encode("winning contents"));
        competed = true;
        yield encoder.encode(" losing remainder");
      } finally {
        closed = true;
      }
    })(), {
      expected: target.attr.revision,
      backup: { parent: fs.root, name: encoder.encode("target-race-history"), expected: null }
    }), error => error instanceof FsError && error.code === "EAGAIN", "FUSE target race must reject");
    assert.ok(competed, "FUSE target race did not consume the competing producer");
    assert.ok(closed, "FUSE target race did not close its producer");
    assert.equal(decoder.decode(await readFuseFile(fs, "/race-target")), "winning contents",
      "FUSE target race changed winning contents");
    await assert.rejects(readFuseFile(fs, "/target-race-history"),
      error => error instanceof FsError && error.code === "ENOENT", "FUSE target race created history");
    assert.equal(decoder.decode(await readFuseFile(fs, "/history")), "original",
      "FUSE target race changed existing history");
  } finally {
    await fs.forget(target.ino, 1);
    await removeFusePath(fs, "/race-target");
  }

  await mkdirFusePath(fs, "/confined");
  await writeFuseFile(fs, "/confined/file", encoder.encode("confined contents"));
  await symlinkFusePath(fs, "/file", "/confined/absolute");
  await symlinkFusePath(fs, "..", "/confined/up");
  const confined = await fs.lookup(fs.root, encoder.encode("confined"));
  try {
    const options = { root: confined.ino };
    assert.equal(decoder.decode(await readFuseFile(fs, "/file", options)), "confined contents",
      "FUSE read did not use its granted root");
    assert.equal(decoder.decode(await readFuseFile(fs, "/absolute", options)), "confined contents",
      "FUSE absolute symlink escaped its granted root");
    for (const path of ["/../file", "/up/file"]) {
      await assert.rejects(readFuseFile(fs, path, options),
        error => error instanceof FsError && error.code === "EACCES", "FUSE read escaped its granted root");
      await assert.rejects(writeFuseFile(fs, path, encoder.encode("escaped write"), options),
        error => error instanceof FsError && error.code === "EACCES", "FUSE write escaped its granted root");
      await assert.rejects(removeFusePath(fs, path, options),
        error => error instanceof FsError && error.code === "EACCES", "FUSE removal escaped its granted root");
      assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents",
        "Denied FUSE operation changed contents outside its granted root");
      assert.equal(decoder.decode(await readFuseFile(fs, "/file", options)), "confined contents",
        "Denied FUSE operation changed contents inside its granted root");
    }
    await writeFuseFile(fs, "/absolute", encoder.encode("confined update"), options);
    assert.equal(decoder.decode(await readFuseFile(fs, "/confined/file")), "confined update",
      "FUSE write through an absolute symlink did not use its granted root");
    await removeFusePath(fs, "/file", options);
    await assert.rejects(readFuseFile(fs, "/confined/file"),
      error => error instanceof FsError && error.code === "ENOENT", "FUSE confined removal left its target");
    assert.equal(decoder.decode(await readFuseFile(fs, "/file")), "published contents",
      "FUSE confined mutation changed contents outside its granted root");
  } finally {
    await fs.forget(confined.ino, 1);
  }
  for (const name of ["absolute", "up"]) await removeFusePath(fs, `/confined/${name}`);
  await rmdirFusePath(fs, "/confined");

  const directory = await fs.opendir(fs.root);
  try {
    assert.deepEqual(await fs.readdir(fs.root, directory, 0n, 0), { entries: [], eof: false },
      "Zero-sized FUSE directory read returned entries or EOF");
    await assert.rejects(fs.readdir(fs.root, directory, -1n, 0),
      error => error instanceof FsError && error.code === "EINVAL", "Zero-sized FUSE directory read accepted an invalid cookie");
    const canceled = new Error("cancel installed zero-sized FUSE directory read");
    await assert.rejects(fs.readdir(fs.root, directory, 0n, 0, { signal: AbortSignal.abort(canceled) }),
      error => error === canceled, "Zero-sized FUSE directory read lost cancellation");
    const first = await fs.readdir(fs.root, directory, 0n, 1);
    assert.equal(first.entries.length, 1, "FUSE directory page size");
    assert.equal(first.eof, false, "FUSE directory ended before its second entry");
    const cookie = first.entries[0].nextOffset;
    assert.notEqual(cookie, 0n, "FUSE directory cookie must advance");
    assert.deepEqual(await fs.readdir(fs.root, directory, cookie, 0), { entries: [], eof: false },
      "Zero-sized FUSE directory continuation returned entries or EOF");
    const second = await fs.readdir(fs.root, directory, cookie, 1);
    assert.equal(second.entries.length, 1, "FUSE directory continuation page size");
    assert.deepEqual([first, second].map(page => decoder.decode(page.entries[0].name)).sort(), ["file", "history"],
      "FUSE directory cookies lost or repeated entries");
    assert.deepEqual(await fs.readdir(fs.root, directory, cookie, 1), second, "FUSE directory cookie replay");
    assert.deepEqual(await fs.readdir(fs.root, directory, 0n, 1), first, "FUSE directory rewind");
    assert.deepEqual(await fs.readdir(fs.root, directory, second.entries[0].nextOffset, 0), { entries: [], eof: false },
      "Zero-sized FUSE directory read inferred EOF without reading");
    assert.deepEqual(await fs.readdir(fs.root, directory, second.entries[0].nextOffset, 1), { entries: [], eof: true },
      "FUSE directory EOF");
  } finally {
    await fs.releasedir(fs.root, directory);
  }
  await assert.rejects(fs.readdir(fs.root, directory, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Released FUSE directory handle must reject");
  await assert.rejects(fs.readdir(fs.root, directory, 0n, 0),
    error => error instanceof FsError && error.code === "EBADF", "Zero-sized FUSE directory read accepted a released handle");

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

  await writeFuseFile(fs, "/lookup-lifetime", encoder.encode("retained by open"));
  const firstLookup = await fs.lookup(fs.root, encoder.encode("lookup-lifetime"));
  const secondLookup = await fs.lookup(fs.root, encoder.encode("lookup-lifetime"));
  assert.equal(firstLookup.ino, secondLookup.ino, "Repeated FUSE lookups changed inode identity");
  await assert.rejects(fs.forget(firstLookup.ino, 3),
    error => error instanceof FsError && error.code === "EINVAL", "FUSE over-forget must reject");
  await fs.forget(firstLookup.ino, 1);
  assert.equal((await fs.getattr(secondLookup.ino)).size, 16n,
    "Forgetting one FUSE lookup invalidated another");
  const pinned = await fs.open(secondLookup.ino, { access: "read" });
  try {
    await fs.forget(secondLookup.ino, 1);
    await removeFusePath(fs, "/lookup-lifetime");
    assert.equal(decoder.decode(await fs.read(secondLookup.ino, pinned, 0n, 64)), "retained by open",
      "FUSE open handle lost its inode after forget and unlink");
  } finally {
    await fs.release(secondLookup.ino, pinned);
  }
  await assert.rejects(fs.getattr(secondLookup.ino),
    error => error instanceof FsError && error.code === "EBADF", "FUSE final release leaked its inode");
} finally {
  await fs.destroy();
}
