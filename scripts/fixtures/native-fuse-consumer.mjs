import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { FsError, mkdirFusePath, openFuseFile, readFuseFile, removeFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/node";

const expected = await readFile(new URL("./package.json", import.meta.url));
const canceled = new Error("cancel installed native FUSE operation");
const signal = AbortSignal.abort(canceled);
const fs = await openRealFuseFileSystem(process.cwd());
try {
  const file = await openFuseFile(fs, "/package.json", { flag: "r" });
  try {
    await assert.rejects(fs.read(file.ino, file.fh, 0n, expected.length, { signal }),
      error => error === canceled, "Installed native FUSE read must preserve cancellation identity");
    assert.equal(await fs.seekEnd(file.ino, file.fh), BigInt(expected.length),
      "Installed native FUSE seek returned the wrong size");
    assert.deepEqual(await fs.read(file.ino, file.fh, 1n, expected.length), new Uint8Array(expected.subarray(1)),
      "Installed native FUSE positioned read returned the wrong bytes");
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, expected.length), new Uint8Array(expected),
      "Installed native FUSE reads must retain independent offsets");
    const foreign = await openRealFuseFileSystem(process.cwd());
    try {
      const own = await openFuseFile(foreign, "/package.json", { flag: "r" });
      try {
        const directory = await fs.opendir(fs.root);
        try {
          await assert.rejects(foreign.getattr(file.ino),
            error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE accepted a foreign inode");
          await assert.rejects(foreign.read(own.ino, file.fh, 0n, expected.length),
            error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE accepted a foreign file handle");
          await assert.rejects(foreign.readdir(foreign.root, directory, 0n, 1),
            error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE accepted a foreign directory handle");
          assert.deepEqual(await foreign.read(own.ino, own.fh, 0n, expected.length), new Uint8Array(expected),
            "Installed native FUSE foreign token rejection damaged the receiving filesystem");
        } finally {
          await fs.releasedir(fs.root, directory);
        }
      } finally {
        await own.release();
      }
    } finally {
      await foreign.destroy();
    }
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, expected.length), new Uint8Array(expected),
      "Installed native FUSE foreign token rejection damaged the owning filesystem");
  } finally {
    await file.release();
  }
  await assert.rejects(fs.read(file.ino, file.fh, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE handle survived release");
  await assert.rejects(readFuseFile(fs, "/missing-native-consumer"),
    error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE lost canonical error identity");

  const expectedNames = await readdir(process.cwd());
  const directory = await fs.opendir(fs.root);
  try {
    await assert.rejects(fs.readdir(fs.root, directory, 0n, 1, { signal }),
      error => error === canceled, "Installed native FUSE directory read must preserve cancellation identity");
    const names = [];
    let offset = 0n;
    let firstPage;
    // The host listing bounds the loop even if native pagination never ends.
    for (let index = 0; index <= expectedNames.length; index++) {
      assert.deepEqual(await fs.readdir(fs.root, directory, offset, 0), { entries: [], eof: false },
        "Installed native FUSE zero-entry page changed contents or EOF");
      const page = await fs.readdir(fs.root, directory, offset, 1);
      firstPage ??= page;
      assert.ok(page.entries.length <= 1, "Installed native FUSE directory exceeded its page size");
      assert.deepEqual(await fs.readdir(fs.root, directory, offset, 1), page,
        "Installed native FUSE directory cookie replay");
      for (const entry of page.entries) {
        assert.notEqual(entry.nextOffset, offset, "Installed native FUSE directory cookie must advance");
        names.push(new TextDecoder().decode(entry.name));
        offset = entry.nextOffset;
      }
      if (page.eof) break;
      assert.equal(page.entries.length, 1, "Installed native FUSE directory made no progress");
    }
    assert.deepEqual(names.sort(), expectedNames.sort(), "Installed native FUSE directory lost or repeated entries");
    assert.deepEqual(await fs.readdir(fs.root, directory, offset, 0), { entries: [], eof: false },
      "Installed native FUSE zero-entry page changed contents or EOF");
    assert.deepEqual(await fs.readdir(fs.root, directory, offset, 1), { entries: [], eof: true },
      "Installed native FUSE directory EOF");
    assert.deepEqual(await fs.readdir(fs.root, directory, 0n, 1), firstPage,
      "Installed native FUSE directory failed to rewind after EOF");
  } finally {
    await fs.releasedir(fs.root, directory);
  }
  await assert.rejects(fs.readdir(fs.root, directory, 0n, 1),
    error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE directory handle survived release");

  // Both runtimes use this same consumer sequentially; remove the fixture even on failure.
  await mkdirFusePath(fs, "/native-mutations");
  try {
    const encoder = new TextEncoder();
    const original = encoder.encode("original");
    const changed = encoder.encode("modified");
    const replacement = encoder.encode("replacement");
    await writeFuseFile(fs, "/native-mutations/file", original);
    const retained = await openFuseFile(fs, "/native-mutations/file", { flag: "r", access: "readwrite" });
    try {
      await renameFusePath(fs, "/native-mutations/file", "/native-mutations/renamed");
      await assert.rejects(readFuseFile(fs, "/native-mutations/file"),
        error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE rename left the old path");
      assert.deepEqual(await readFuseFile(fs, "/native-mutations/renamed"), original,
        "Installed native FUSE rename lost bytes");
      await removeFusePath(fs, "/native-mutations/renamed");
      await assert.rejects(readFuseFile(fs, "/native-mutations/renamed"),
        error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE unlink left the renamed path");
      await writeFuseFile(fs, "/native-mutations/file", replacement);
      await assert.rejects(fs.write(retained.ino, retained.fh, 0n, changed, { signal }),
        error => error === canceled, "Installed native FUSE write must preserve cancellation identity");
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), original,
        "Installed native FUSE retained handle lost bytes after rename, unlink and path reuse");
      assert.equal(await fs.write(retained.ino, retained.fh, 0n, changed), changed.length,
        "Installed native FUSE retained handle returned the wrong write count");
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), changed,
        "Installed native FUSE retained handle lost writes after unlink");
      assert.deepEqual(await readFuseFile(fs, "/native-mutations/file"), replacement,
        "Installed native FUSE retained writes changed the replacement file");
      await assert.rejects(fs.setattr(retained.ino, { size: 0n }, retained.fh, { signal }),
        error => error === canceled, "Installed native FUSE truncate must preserve cancellation identity");
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), changed,
        "Installed native FUSE canceled truncate changed retained contents");
      const shrunk = await fs.setattr(retained.ino, { size: 3n }, retained.fh);
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64), changed.subarray(0, 3),
        "Installed native FUSE retained truncate did not shrink contents");
      assert.equal(shrunk.size, 3n, "Installed native FUSE truncate returned stale metadata");
      assert.equal((await fs.getattr(retained.ino, retained.fh)).size, 3n,
        "Installed native FUSE retained truncate left stale metadata");
      assert.equal(await fs.seekEnd(retained.ino, retained.fh), 3n,
        "Installed native FUSE retained truncate left a stale end position");
      const grown = await fs.setattr(retained.ino, { size: 6n }, retained.fh);
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, 64),
        Uint8Array.of(...changed.subarray(0, 3), 0, 0, 0),
        "Installed native FUSE retained truncate did not zero-fill growth");
      assert.equal(grown.size, 6n, "Installed native FUSE growth returned stale metadata");
      assert.equal((await fs.getattr(retained.ino, retained.fh)).size, 6n,
        "Installed native FUSE retained growth left stale metadata");
      assert.equal(await fs.seekEnd(retained.ino, retained.fh), 6n,
        "Installed native FUSE retained growth left a stale end position");
      assert.deepEqual(await readFuseFile(fs, "/native-mutations/file"), replacement,
        "Installed native FUSE retained truncate changed the replacement file");
    } finally {
      await retained.release();
    }
    await assert.rejects(fs.read(retained.ino, retained.fh, 0n, 1),
      error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE retained handle survived release");

    await writeFuseFile(fs, "/native-mutations/replace-source", replacement);
    await writeFuseFile(fs, "/native-mutations/replace-target", original);
    const source = await openFuseFile(fs, "/native-mutations/replace-source", { flag: "r" });
    try {
      const target = await openFuseFile(fs, "/native-mutations/replace-target", { flag: "r", access: "readwrite" });
      try {
        await renameFusePath(fs, "/native-mutations/replace-source", "/native-mutations/replace-target");
        assert.deepEqual(await fs.read(source.ino, source.fh, 0n, 64), replacement,
          "Installed native FUSE replacement rename damaged the source handle");
        assert.deepEqual(await fs.read(target.ino, target.fh, 0n, 64), original,
          "Installed native FUSE replacement rename damaged the old destination handle");
        assert.deepEqual(await readFuseFile(fs, "/native-mutations/replace-target"), replacement,
          "Installed native FUSE replacement rename lost source bytes");
        await assert.rejects(readFuseFile(fs, "/native-mutations/replace-source"),
          error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE replacement rename left the source path");
        assert.equal((await fs.getattr(target.ino, target.fh)).nlink, 0n,
          "Installed native FUSE replacement rename retained the old destination link");
        assert.equal(await fs.write(target.ino, target.fh, 0n, changed), changed.length);
        assert.deepEqual(await fs.read(target.ino, target.fh, 0n, 64), changed,
          "Installed native FUSE old destination handle lost writes");
        assert.deepEqual(await readFuseFile(fs, "/native-mutations/replace-target"), replacement,
          "Installed native FUSE old destination write changed the replacement");
      } finally {
        await target.release();
      }
      await assert.rejects(fs.getattr(target.ino),
        error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE replacement rename leaked the old destination inode");
    } finally {
      await source.release();
    }

    await mkdirFusePath(fs, "/native-mutations/confined");
    await writeFuseFile(fs, "/native-mutations/confined/file", original);
    await symlinkFusePath(fs, "/file", "/native-mutations/confined/absolute");
    await symlinkFusePath(fs, "..", "/native-mutations/confined/up");
    const parent = await fs.lookup(fs.root, encoder.encode("native-mutations"));
    try {
      const confined = await fs.lookup(parent.ino, encoder.encode("confined"));
      try {
        for (const [name, target] of [["absolute", "/file"], ["up", ".."]]) {
          const link = await fs.lookup(confined.ino, encoder.encode(name));
          try {
            assert.equal(link.attr.type, "symlink", "Installed native FUSE lookup followed a symlink");
            assert.deepEqual(await fs.readlink(link.ino), encoder.encode(target),
              "Installed native FUSE changed a symlink target");
          } finally {
            await fs.forget(link.ino, 1);
          }
        }
        const options = { root: confined.ino };
        assert.deepEqual(await readFuseFile(fs, "/absolute", options), original,
          "Installed native FUSE absolute symlink escaped its granted root");
        for (const path of ["/../file", "/up/file"]) {
          await assert.rejects(readFuseFile(fs, path, options),
            error => error instanceof FsError && error.code === "EACCES", "Installed native FUSE read escaped its granted root");
          await assert.rejects(writeFuseFile(fs, path, changed, options),
            error => error instanceof FsError && error.code === "EACCES", "Installed native FUSE write escaped its granted root");
          await assert.rejects(removeFusePath(fs, path, options),
            error => error instanceof FsError && error.code === "EACCES", "Installed native FUSE removal escaped its granted root");
        }
        await writeFuseFile(fs, "/absolute", changed, options);
        assert.deepEqual(await readFuseFile(fs, "/file", options), changed,
          "Installed native FUSE confined write did not reach its target");
        assert.deepEqual(await readFuseFile(fs, "/native-mutations/file"), replacement,
          "Installed native FUSE confined operations changed the outside file");
      } finally {
        await fs.forget(confined.ino, 1);
      }
      await mkdirFusePath(fs, "/native-mutations/byte-names");
      const directory = await fs.lookup(parent.ino, encoder.encode("byte-names"));
      const first = Uint8Array.of(0xff), second = Uint8Array.of(0xfe), renamed = Uint8Array.of(0xfd);
      try {
        // These distinct names all decode to the same Unicode replacement character.
        for (const name of [first, second]) {
          const file = await fs.create(directory.ino, name, { flag: "w" });
          try {
            assert.equal(file.creation, "created", "Installed native FUSE collapsed distinct byte names");
            assert.equal(await fs.write(file.ino, file.fh, 0n, name), name.length);
          } finally {
            try { await fs.release(file.ino, file.fh); }
            finally { await fs.forget(file.ino, 1); }
          }
        }
        const handle = await fs.opendir(directory.ino);
        try {
          const page = await fs.readdir(directory.ino, handle, 0n, 3);
          assert.deepEqual(page.entries.map(entry => entry.name).sort((a, b) => a[0] - b[0]), [second, first],
            "Installed native FUSE directory changed byte names");
        } finally {
          await fs.releasedir(directory.ino, handle);
        }
        await fs.rename(directory.ino, first, directory.ino, renamed);
        await assert.rejects(fs.lookup(directory.ino, first),
          error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE rename left the original byte name");
        for (const [name, contents] of [[renamed, first], [second, second]]) {
          const file = await fs.lookup(directory.ino, name);
          try {
            const handle = await fs.open(file.ino, { access: "read" });
            try {
              assert.deepEqual(await fs.read(file.ino, handle, 0n, 2), contents,
                "Installed native FUSE lookup changed byte-name contents");
            } finally {
              await fs.release(file.ino, handle);
            }
          } finally {
            await fs.forget(file.ino, 1);
          }
          await fs.unlink(directory.ino, name);
          await assert.rejects(fs.lookup(directory.ino, name),
            error => error instanceof FsError && error.code === "ENOENT", "Installed native FUSE unlink left a byte name");
        }
      } finally {
        try {
          // Cleanup uses raw names too, including when a listing check fails.
          for (const name of [first, second, renamed]) {
            await fs.unlink(directory.ino, name).catch(error => {
              if (!(error instanceof FsError && error.code === "ENOENT")) throw error;
            });
          }
        } finally {
          await fs.forget(directory.ino, 1);
        }
      }
      await writeFuseFile(fs, "/native-mutations/hardlink-source", original);
      const source = await openFuseFile(fs, "/native-mutations/hardlink-source", { flag: "r", access: "readwrite" });
      try {
        const linked = await fs.link(source.ino, parent.ino, encoder.encode("hardlink"));
        try {
          assert.equal(linked.ino, source.ino, "Installed native FUSE hard link changed inode identity");
          assert.equal((await fs.getattr(source.ino, source.fh)).nlink, 2n,
            "Installed native FUSE hard link count did not increase");
          const alias = await openFuseFile(fs, "/native-mutations/hardlink", { flag: "r", access: "readwrite" });
          try {
            assert.equal(alias.ino, source.ino, "Installed native FUSE hard link lookup changed inode identity");
            assert.equal(await fs.write(alias.ino, alias.fh, 0n, changed), changed.length);
            assert.deepEqual(await fs.read(source.ino, source.fh, 0n, 64), changed,
              "Installed native FUSE hard link did not share writes");
            await fs.unlink(parent.ino, encoder.encode("hardlink-source"));
            assert.equal((await fs.getattr(alias.ino, alias.fh)).nlink, 1n,
              "Installed native FUSE hard link count did not decrease");
            assert.deepEqual(await readFuseFile(fs, "/native-mutations/hardlink"), changed,
              "Installed native FUSE unlink damaged the remaining hard link");
            await fs.unlink(parent.ino, encoder.encode("hardlink"));
            assert.equal((await fs.getattr(source.ino, source.fh)).nlink, 0n,
              "Installed native FUSE last hard link removal retained a link count");
            assert.deepEqual(await fs.read(alias.ino, alias.fh, 0n, 64), changed,
              "Installed native FUSE hard link lost retained contents");
          } finally {
            await alias.release();
          }
        } finally {
          await fs.forget(linked.ino, 1);
        }
      } finally {
        await source.release();
      }
      await assert.rejects(fs.getattr(source.ino),
        error => error instanceof FsError && error.code === "EBADF", "Installed native FUSE hard link leaked its inode");
    } finally {
      await fs.forget(parent.ino, 1);
    }
  } finally {
    await removeFusePath(fs, "/native-mutations", { recursive: true });
  }
} finally {
  await fs.destroy();
}
