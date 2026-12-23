import assert from "node:assert/strict";
import * as rootExports from "poe-code/safe-fs";
import * as coreExports from "poe-code/safe-fs/core";
import {
  createMemoryFuseFileSystem,
  FsError,
  getFuseRuntimeIdentity,
  readFuseFile,
  readFuseFileStream,
  removeFusePath,
  renameFusePath,
  toByteSource,
  writeFuseFile,
  type FuseFileSystem
} from "poe-code/safe-fs/core";
import {
  FsError as PublicFsError,
  getFuseRuntimeIdentity as publicRuntimeIdentity,
  readFuseFile as publicRead,
  type FuseFileSystem as PublicFileSystem
} from "@poe-platform/safe-fs/core";
import { createConfigStore, defineScope } from "poe-code/config";

for (const [specifier, exports] of [["poe-code/safe-fs", rootExports], ["poe-code/safe-fs/core", coreExports]] as const) {
  for (const name of ["MemoryFileSystem", "RealFileSystem", "S3FileSystem", "WebDavFileSystem",
    "MountFileSystem", "ReadOnlyFileSystem", "OverlayFileSystem", "ObjectAuthority",
    "createHostFileSystem", "scopeFileSystem", "retainFileSystemCleanup", "openFileDescriptor", "compareIdentity", "compareFileVersion"]) {
    assert.equal(name in exports, false, `Legacy filesystem export: ${specifier} ${name}`);
  }
}

export const fs: FuseFileSystem = createMemoryFuseFileSystem();
const publicFs: PublicFileSystem = fs;
try {
  if (FsError !== PublicFsError || getFuseRuntimeIdentity(fs) !== publicRuntimeIdentity(publicFs)) {
    throw new Error("Root and public SafeFS must share runtime identity");
  }
  await writeFuseFile(fs, "/before", new TextEncoder().encode("FUSE consumer"));
  await renameFusePath(fs, "/before", "/after");
  if (new TextDecoder().decode(await publicRead(publicFs, "/after")) !== "FUSE consumer") {
    throw new Error("Public SafeFS could not read the root consumer's renamed file");
  }
  // Observe the installed runtime's actual reads and handle cleanup, so a
  // buffered implementation cannot pass by returning the right final bytes.
  const read = publicFs.read;
  const release = publicFs.release;
  const reads: number[] = [];
  let releases = 0;
  publicFs.read = (...args) => {
    reads.push(args[3]);
    return read.call(publicFs, ...args);
  };
  publicFs.release = (...args) => {
    releases++;
    return release.call(publicFs, ...args);
  };
  try {
    const stream = readFuseFileStream(publicFs, "/after", { start: 1, endExclusive: 5, chunkSize: 2 });
    try {
      assert.deepEqual(reads, [], "FUSE stream must acquire lazily");
      assert.deepEqual((await stream.next()).value, new TextEncoder().encode("US"), "FUSE stream range start");
      assert.deepEqual(reads, [2], "FUSE stream must preserve backpressure");
      await writeFuseFile(publicFs, "/after", new TextEncoder().encode("changed"));
      assert.deepEqual((await stream.next()).value, new TextEncoder().encode("E "), "FUSE snapshot must remain stable during streaming");
      assert.equal((await stream.next()).done, true, "FUSE stream range end");
      assert.deepEqual(reads, [2, 2], "FUSE stream must bound positioned reads");
    } finally {
      await stream.return(undefined);
    }
    await writeFuseFile(publicFs, "/after", new TextEncoder().encode("FUSE consumer"));

    const early = readFuseFileStream(publicFs, "/after", { chunkSize: 2 });
    let beforeRelease = releases;
    try {
      assert.deepEqual((await early.next()).value, new TextEncoder().encode("FU"));
      beforeRelease = releases;
    } finally {
      await early.return(undefined);
    }
    assert.equal(releases, beforeRelease + 1, "FUSE stream early return must release its handle");

    const controller = new AbortController();
    const reason = new Error("cancel installed streaming read");
    const canceled = readFuseFileStream(publicFs, "/after", { chunkSize: 2, signal: controller.signal });
    try {
      assert.deepEqual((await canceled.next()).value, new TextEncoder().encode("FU"));
      const beforeRead = reads.length;
      beforeRelease = releases;
      controller.abort(reason);
      await assert.rejects(canceled.next(), error => error === reason, "FUSE stream must preserve cancellation identity");
      assert.equal(reads.length, beforeRead, "Canceled FUSE stream must not read again");
      assert.equal(releases, beforeRelease + 1, "Canceled FUSE stream must release its handle");
    } finally {
      await canceled.return(undefined);
    }
  } finally {
    publicFs.read = read;
    publicFs.release = release;
  }
  await writeFuseFile(publicFs, "/config.json", new TextEncoder().encode(JSON.stringify({
    consumer: { value: "FUSE consumer" }
  })));
  const config = createConfigStore({ fs: publicFs, filePath: "/config.json" }).scope(defineScope("consumer", {
    value: { type: "string", default: "", doc: "Installed FUSE consumer value" }
  }));
  if (await config.get("value") !== "FUSE consumer") {
    throw new Error("Root configuration could not read public SafeFS");
  }
  await config.set("value", "updated");
  const stored = JSON.parse(new TextDecoder().decode(await publicRead(publicFs, "/config.json")));
  if (stored.consumer?.value !== "updated") {
    throw new Error("Root configuration did not write to public SafeFS");
  }
  const expectedNames = ["after", "config.json"];
  const directory = await fs.opendir(fs.root);
  try {
    assert.deepEqual(await publicFs.readdir(fs.root, directory, 0n, 0), { entries: [], eof: false },
      "FUSE zero-entry directory probe must not enumerate");
    const names: string[] = [];
    const pages = [];
    let offset = 0n;
    let eof = false;
    for (let pageNumber = 0; pageNumber <= expectedNames.length; pageNumber++) {
      const page = await publicFs.readdir(fs.root, directory, offset, 1);
      pages.push(page);
      if (page.entries.length > 1) throw new Error("FUSE directory cookies exceeded the page bound");
      for (const entry of page.entries) {
        if (entry.nextOffset === 0n || entry.nextOffset === offset) {
          throw new Error("FUSE directory cookies did not advance");
        }
        names.push(new TextDecoder().decode(entry.name));
        offset = entry.nextOffset;
      }
      eof = page.eof;
      if (eof) break;
    }
    assert.equal(eof, true, "FUSE directory EOF must terminate enumeration");
    if (JSON.stringify(names.sort()) !== JSON.stringify(expectedNames)) {
      throw new Error("FUSE directory cookies lost or repeated entries");
    }
    assert.deepEqual(await publicFs.readdir(fs.root, directory, offset, 0), { entries: [], eof: false },
      "FUSE zero-entry directory probe must not report EOF");
    assert.deepEqual(await publicFs.readdir(fs.root, directory, offset, 1), { entries: [], eof: true },
      "FUSE directory EOF must remain readable after a probe");
    assert.deepEqual(await publicFs.readdir(fs.root, directory, 0n, 1), pages[0],
      "FUSE directory rewind must repeat the first page");
    assert.deepEqual(await publicFs.readdir(fs.root, directory, pages[0]!.entries[0]!.nextOffset, 1), pages[1],
      "FUSE directory cookie replay must repeat its continuation");
  } finally {
    await publicFs.releasedir(fs.root, directory);
  }
  await assert.rejects(publicFs.readdir(fs.root, directory, 0n, 0),
    error => error instanceof PublicFsError && error.code === "EBADF", "Released FUSE directory handle must reject probes");

  const retained = await fs.lookup(fs.root, new TextEncoder().encode("after"));
  try {
    const handle = await publicFs.open(retained.ino, { access: "read" });
    try {
      await renameFusePath(fs, "/after", "/before");
      await removeFusePath(fs, "/before");
      await writeFuseFile(fs, "/after", new TextEncoder().encode("replacement"));
      const contents = await publicFs.read(retained.ino, handle, 0n, 64);
      if (new TextDecoder().decode(contents) !== "FUSE consumer") {
        throw new Error("Retained FUSE handle lost its original bytes after rename, unlink and path reuse");
      }
    } finally {
      await fs.release(retained.ino, handle);
    }
  } finally {
    await fs.forget(retained.ino, 1);
  }

  // Publication must preserve history independently of retained writable handles.
  const original = await publicFs.lookup(fs.root, new TextEncoder().encode("after"));
  try {
    assert.ok(original.attr.revision, "FUSE publication requires an opaque revision");
    assert.ok(fs.publish && publicFs.openSnapshot && publicFs.write, "Missing FUSE publication or snapshot capability");
    const handle = await publicFs.open(original.ino, { access: "readwrite" });
    try {
      const snapshot = await publicFs.openSnapshot(original.ino);
      try {
        const published = await fs.publish(fs.root, new TextEncoder().encode("after"), (async function* () {
          yield new TextEncoder().encode("published ");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/after")), "replacement",
            "FUSE publication exposed a partial stream");
          yield new TextEncoder().encode("contents");
        })(), {
          expected: original.attr.revision,
          backup: { parent: fs.root, name: new TextEncoder().encode("backup"), expected: null }
        });
        try {
          assert.notEqual(published.ino, original.ino, "FUSE publication reused the replaced inode");
          const backup = await publicFs.lookup(fs.root, new TextEncoder().encode("backup"));
          try {
            assert.notEqual(backup.ino, original.ino, "FUSE backup must have an independent inode");
          } finally {
            await fs.forget(backup.ino, 1);
          }
          assert.equal(new TextDecoder().decode(await publicFs.read(original.ino, handle, 0n, 64)), "replacement");
          const mutation = new TextEncoder().encode("changed-old");
          assert.equal(await publicFs.write(original.ino, handle, 0n, mutation), mutation.byteLength);
          assert.equal(new TextDecoder().decode(await publicFs.read(original.ino, handle, 0n, 64)), "changed-old");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/backup")), "replacement",
            "FUSE backup changed through the old retained handle");
          assert.equal(new TextDecoder().decode(await publicFs.read(original.ino, snapshot, 0n, 64)), "replacement",
            "FUSE snapshot changed through the old retained handle");
          await assert.rejects(fs.publish(fs.root, new TextEncoder().encode("after"), toByteSource(new TextEncoder().encode("stale")), {
            expected: original.attr.revision
          }), error => error instanceof PublicFsError && error.code === "EAGAIN", "Stale FUSE publication must reject");

          assert.ok(published.attr.revision, "Published FUSE entry requires a revision");
          const controller = new AbortController();
          const canceled = new Error("cancel installed publication");
          let closed = false;
          await assert.rejects(fs.publish(fs.root, new TextEncoder().encode("after"), (async function* () {
            try {
              yield new TextEncoder().encode("partial");
              controller.abort(canceled);
              yield new TextEncoder().encode("canceled");
            } finally {
              closed = true;
            }
          })(), { expected: published.attr.revision, signal: controller.signal }),
          error => error === canceled, "Canceled FUSE publication must reject");
          assert.ok(closed, "Canceled FUSE publication did not close its stream");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/after")), "published contents",
            "Failed FUSE publication changed committed contents");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/backup")), "replacement",
            "Failed FUSE publication changed history");

          const producerError = new Error("installed publication producer failed");
          await assert.rejects(fs.publish(fs.root, new TextEncoder().encode("after"), (async function* () {
            yield new TextEncoder().encode("partial");
            throw producerError;
          })(), {
            expected: published.attr.revision,
            backup: { parent: fs.root, name: new TextEncoder().encode("failed-backup"), expected: null }
          }), error => error === producerError, "FUSE producer failure must preserve error identity");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/after")), "published contents",
            "FUSE producer failure changed committed contents");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/backup")), "replacement",
            "FUSE producer failure changed existing history");
          await assert.rejects(publicRead(publicFs, "/failed-backup"),
            error => error instanceof PublicFsError && error.code === "ENOENT",
            "FUSE producer failure created history");

          await assert.rejects(fs.publish(fs.root, new TextEncoder().encode("after"),
            toByteSource(new TextEncoder().encode("must not replace history")), {
              expected: published.attr.revision,
              backup: { parent: fs.root, name: new TextEncoder().encode("backup"), expected: null }
            }), error => error instanceof PublicFsError && error.code === "EEXIST",
          "FUSE backup collision must reject");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/after")), "published contents",
            "FUSE backup collision changed committed contents");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/backup")), "replacement",
            "FUSE backup collision changed history");

          let competed = false;
          await assert.rejects(fs.publish(fs.root, new TextEncoder().encode("after"), (async function* () {
            yield new TextEncoder().encode("losing partial");
            const winner = await fs.publish!(fs.root, new TextEncoder().encode("after"),
              toByteSource(new TextEncoder().encode("winning contents")), { expected: published.attr.revision! });
            await publicFs.forget(winner.ino, 1);
            competed = true;
            yield new TextEncoder().encode(" losing remainder");
          })(), {
            expected: published.attr.revision,
            backup: { parent: fs.root, name: new TextEncoder().encode("raced-backup"), expected: null }
          }), error => error instanceof PublicFsError && error.code === "EAGAIN",
          "FUSE publication race must recheck the revision at commit");
          assert.ok(competed, "FUSE publication race did not consume the competing producer");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/after")), "winning contents",
            "FUSE publication race changed the winning contents");
          assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/backup")), "replacement",
            "FUSE publication race changed existing history");
          await assert.rejects(publicRead(publicFs, "/raced-backup"),
            error => error instanceof PublicFsError && error.code === "ENOENT",
            "FUSE publication race created history");
        } finally {
          await publicFs.forget(published.ino, 1);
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
  await removeFusePath(fs, "/backup");
  await removeFusePath(fs, "/after");
  await removeFusePath(fs, "/config.json");
  for (const filename of ["/before", "/after", "/backup", "/config.json"]) {
    try {
      await readFuseFile(fs, filename);
    } catch (error) {
      if (error instanceof PublicFsError && error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error("Removed FUSE path still exists: " + filename);
  }
} finally {
  await fs.destroy();
}
