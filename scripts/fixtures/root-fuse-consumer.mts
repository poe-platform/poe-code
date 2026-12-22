import assert from "node:assert/strict";
import * as rootExports from "poe-code/safe-fs";
import * as coreExports from "poe-code/safe-fs/core";
import {
  createMemoryFuseFileSystem,
  FsError,
  getFuseRuntimeIdentity,
  mkdirFusePath,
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
import { Shell } from "poe-code/safe-bash/shell";
import { baseAgentCommands } from "@poe-platform/safe-bash/registry";
import { trashCommands } from "@poe-platform/safe-bash/commands/trash";
import { makeFsModule, run } from "poe-code/safe-js/core";
import { createConfigStore, defineScope } from "poe-code/config";

for (const [specifier, exports] of [["poe-code/safe-fs", rootExports], ["poe-code/safe-fs/core", coreExports]] as const) {
  for (const name of ["MemoryFileSystem", "RealFileSystem", "S3FileSystem", "WebDavFileSystem",
    "MountFileSystem", "ReadOnlyFileSystem", "OverlayFileSystem", "ObjectAuthority",
    "createHostFileSystem", "scopeFileSystem", "retainFileSystemCleanup", "openFileDescriptor", "compareIdentity", "compareFileVersion"]) {
    assert.equal(name in exports, false, `Legacy filesystem export: ${specifier} ${name}`);
  }
}

export { Shell, makeFsModule };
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
  const guest = await run(`
    import * as fs from "fs";
    const contents = await fs.readFile("/after", "utf8");
    await fs.writeFile("/safejs-before", contents);
    await fs.rename("/safejs-before", "/safejs-created");
    return contents;
  `, { modules: { fs: makeFsModule({ adapter: publicFs }) } });
  if (!guest.ok || guest.returnValue !== "FUSE consumer") {
    throw new Error(`Root SafeJS could not use public SafeFS: ${JSON.stringify(guest)}`);
  }
  if (new TextDecoder().decode(await publicRead(publicFs, "/safejs-created")) !== "FUSE consumer") {
    throw new Error("SafeJS did not write and rename the file on public SafeFS");
  }
  // The host owns trash storage. Ordinary rm must never invoke these hooks,
  // even while the explicit trash plugin is installed on the same shell.
  // Restore through a backing directory, outside the shell's virtual device root.
  await mkdirFusePath(publicFs, "/trash");
  const trashDirectory = await publicFs.lookup(publicFs.root, new TextEncoder().encode("trash"));
  const trashCalls: string[] = [];
  publicFs.trashPut = async (parent, name) => {
    assert.equal(parent, publicFs.root);
    assert.equal(new TextDecoder().decode(name), "trash-file");
    trashCalls.push("put");
    await renameFusePath(publicFs, "/trash-file", "/trashed-file");
  };
  publicFs.trashList = async directory => {
    assert.equal(directory, trashDirectory.ino);
    trashCalls.push("list");
    return [{ item: "trashed-file", path: "/trash-file", deletionDate: "2026-12-01" }];
  };
  publicFs.trashRestore = async (directory, item) => {
    assert.equal(directory, trashDirectory.ino);
    assert.equal(item, "trashed-file");
    trashCalls.push("restore");
    await renameFusePath(publicFs, "/trashed-file", "/trash-file");
  };
  const shell = new Shell({ fs: publicFs });
  try {
    const result = await shell.exec('value=$(< /after); [[ "$value" == "FUSE consumer" ]] && : > /shell-created');
    if (result.exitCode !== 0 || result.stdout !== "" || result.stderr !== "") {
      throw new Error(`Root shell could not use public SafeFS: ${JSON.stringify(result)}`);
    }
    assert.equal((await publicRead(publicFs, "/shell-created")).byteLength, 0);

    shell.use(baseAgentCommands()).use(trashCommands({ replace: true }));
    await writeFuseFile(publicFs, "/remove-file", new TextEncoder().encode("remove"));
    await mkdirFusePath(publicFs, "/remove-directory/nested", { recursive: true });
    await writeFuseFile(publicFs, "/remove-directory/nested/file", new TextEncoder().encode("remove tree"));
    for (const [command, filename] of [
      ["rm /remove-file", "/remove-file"],
      ["rm -rf /remove-directory", "/remove-directory"]
    ] as const) {
      const removed = await shell.exec(command);
      assert.equal(removed.exitCode, 0, `${command}: ${removed.stderr}`);
      assert.equal(removed.stdout, "", command);
      assert.equal(removed.stderr, "", command);
      assert.deepEqual(trashCalls, [], "Ordinary rm must not invoke trash");
      await assert.rejects(publicRead(publicFs, filename),
        error => error instanceof PublicFsError && error.code === "ENOENT", "Ordinary rm must remove " + filename);
    }
    await writeFuseFile(publicFs, "/trash-file", new TextEncoder().encode("restore me"));
    const trashed = await shell.exec("trash-put /trash-file");
    assert.equal(trashed.exitCode, 0, trashed.stderr);
    assert.deepEqual(trashCalls, ["put"], "Explicit trash must invoke filesystem trash");
    await assert.rejects(publicRead(publicFs, "/trash-file"),
      error => error instanceof PublicFsError && error.code === "ENOENT");
    assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/trashed-file")), "restore me");
    const listed = await shell.exec("trash-list", { cwd: "/trash" });
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(listed.stdout.includes("2026-12-01") && listed.stdout.includes("/trash-file"),
      "Trash listing must expose the retained entry");
    const restored = await shell.exec("trash-restore trashed-file", { cwd: "/trash" });
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.deepEqual(trashCalls, ["put", "list", "restore"]);
    assert.equal(new TextDecoder().decode(await publicRead(publicFs, "/trash-file")), "restore me");
    await removeFusePath(publicFs, "/trash-file");
  } finally {
    await shell.dispose();
    await publicFs.forget(trashDirectory.ino, 1);
  }
  // Disposing a shell must leave its caller-owned filesystem usable.
  if ((await publicRead(publicFs, "/shell-created")).byteLength !== 0) {
    throw new Error("Shell redirection did not create an empty file on public SafeFS");
  }

  const expectedNames = ["after", "config.json", "safejs-created", "shell-created", "trash"];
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
  await removeFusePath(fs, "/shell-created");
  await removeFusePath(fs, "/safejs-created");
  await removeFusePath(fs, "/after");
  await removeFusePath(fs, "/config.json");
  for (const filename of ["/before", "/after", "/backup", "/shell-created", "/safejs-before", "/safejs-created", "/config.json"]) {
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
