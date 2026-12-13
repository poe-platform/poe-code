import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/index.js";
import { writeFuseFile, readFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

for (const layer of ["upper", "lower", "mixed"] as const) {
  test(`overlay bounds ${layer} backing pages for a large caller limit`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    for (let index = 0; index < 300; index++) {
      const path = `/file${index.toString().padStart(3, "0")}`;
      await writeFuseFile(layer === "upper" ? upper : lower, path, bytes("lower"));
      if (layer === "mixed" && index < 100) await writeFuseFile(upper, path, bytes("upper"));
    }
    const fs = createOverlayFuseFileSystem({ upper, lower });
    const dh = await fs.opendir(fs.root);
    const reads = [0, 0], releases = [0, 0];
    for (const [index, backing] of [upper, lower].entries()) {
      const read = backing.readdir, release = backing.releasedir;
      backing.readdir = async (...args) => {
        assert.ok(args[3] <= 128, `backing page requested ${args[3]} entries`);
        if (args[3]) reads[index]!++;
        return read(...args);
      };
      backing.releasedir = async (...args) => { releases[index]!++; await release(...args); };
    }
    try {
      const page = await fs.readdir(fs.root, dh, 0n, Number.MAX_SAFE_INTEGER);
      assert.equal(page.eof, true);
      assert.deepEqual(page.entries, Array.from({ length: 300 }, (_, index) => ({
        name: bytes(`file${index.toString().padStart(3, "0")}`), type: "file", nextOffset: BigInt(index + 1),
      })));
      assert.deepEqual(reads, layer === "upper" ? [3, 1] : [1, 3]);
      const replay = await fs.readdir(fs.root, dh, 90n, 150);
      assert.equal(replay.eof, false);
      assert.deepEqual(replay.entries, page.entries.slice(90, 240));
      assert.deepEqual(await fs.readdir(fs.root, dh, 300n, 0), { entries: [], eof: false });
      assert.deepEqual(await fs.readdir(fs.root, dh, 300n, Number.MAX_SAFE_INTEGER), { entries: [], eof: true });
    } finally {
      await fs.releasedir(fs.root, dh);
      await fs.destroy(); await upper.destroy(); await lower.destroy();
      assert.deepEqual(releases, [1, 1]);
    }
  });
}

for (const layer of ["upper", "lower"] as const) {
  for (const maximum of [1, 10]) {
    test(`overlay rejects a zero ${layer} continuation cookie with ${maximum}-entry pages`, async () => {
      const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
      const backing = layer === "upper" ? upper : lower;
      await writeFuseFile(backing, "/first", bytes("one"));
      await writeFuseFile(backing, "/second", bytes("two"));
      const fs = createOverlayFuseFileSystem({ upper, lower });
      const dh = await fs.opendir(fs.root), read = backing.readdir;
      let releases = 0;
      const release = backing.releasedir;
      backing.releasedir = async (...args) => { releases++; await release(...args); };
      try {
        let offset = 0n;
        if (maximum === 1) {
          const first = await fs.readdir(fs.root, dh, offset, 1);
          assert.deepEqual(first.entries, [{ name: bytes("first"), type: "file", nextOffset: 1n }]);
          offset = first.entries[0]!.nextOffset;
        }
        backing.readdir = async (...args) => {
          const page = await read(...args);
          return { ...page, entries: page.entries.map((entry, index) => index === page.entries.length - 1 ? { ...entry, nextOffset: 0n } : entry) };
        };
        await assert.rejects(fs.readdir(fs.root, dh, offset, maximum), { code: "EIO" });
        backing.readdir = read;
        await assert.rejects(fs.readdir(fs.root, dh, offset + 1n, 10), { code: "EINVAL" });
        const page = await fs.readdir(fs.root, dh, offset, 10);
        assert.equal(page.eof, true);
        assert.deepEqual(page.entries, [
          ...(offset === 0n ? [{ name: bytes("first"), type: "file", nextOffset: 1n }] : []),
          { name: bytes("second"), type: "file", nextOffset: 2n },
        ]);
      } finally {
        backing.readdir = read;
        await fs.releasedir(fs.root, dh);
        await fs.destroy(); await upper.destroy(); await lower.destroy();
        assert.equal(releases, 1);
      }
    });
  }
}

for (const layer of ["upper", "lower"] as const) {
  for (const malformed of ["entries", "eof"] as const) {
    for (const maximum of [0, 10]) {
      test(`overlay refuses ${layer} probe ${malformed} before reading a ${maximum}-entry page`, async () => {
        const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
        const backing = layer === "upper" ? upper : lower;
        await writeFuseFile(backing, "/first", bytes("one"));
        const fs = createOverlayFuseFileSystem({ upper, lower });
        const dh = await fs.opendir(fs.root), read = backing.readdir;
        let pages = 0, releases = 0;
        const release = backing.releasedir;
        backing.releasedir = async (...args) => { releases++; await release(...args); };
        backing.readdir = async (...args) => {
          const page = await read(...args);
          if (args[3] !== 0) { pages++; return page; }
          return malformed === "eof" ? { entries: [], eof: true } : {
            entries: [{ name: bytes("unexpected"), type: "file", nextOffset: 1n }], eof: false,
          };
        };
        try {
          await assert.rejects(fs.readdir(fs.root, dh, 0n, maximum), { code: "EIO" });
          assert.equal(pages, 0);
          backing.readdir = read;
          await assert.rejects(fs.readdir(fs.root, dh, 1n, 10), { code: "EINVAL" });
          assert.deepEqual(await fs.readdir(fs.root, dh, 0n, 0), { entries: [], eof: false });
          const page = await fs.readdir(fs.root, dh, 0n, 10);
          assert.equal(page.eof, true);
          assert.deepEqual(page.entries, [{ name: bytes("first"), type: "file", nextOffset: 1n }]);
        } finally {
          backing.readdir = read;
          await fs.releasedir(fs.root, dh);
          await fs.destroy(); await upper.destroy(); await lower.destroy();
          assert.equal(releases, 1);
        }
      });
    }
  }
}

for (const layer of ["upper", "lower"] as const) {
  for (const name of [new Uint8Array(), bytes("."), bytes(".."), bytes("../escape"), bytes("nul\0name"), new Uint8Array(256).fill(97)]) {
    test(`overlay rejects invalid ${layer} directory name ${JSON.stringify(new TextDecoder().decode(name))} without issuing cookies`, async () => {
      const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
      const backing = layer === "upper" ? upper : lower;
      await writeFuseFile(backing, "/first", bytes("one"));
      await writeFuseFile(backing, "/second", bytes("two"));
      const fs = createOverlayFuseFileSystem({ upper, lower });
      const dh = await fs.opendir(fs.root), read = backing.readdir;
      backing.readdir = async (...args) => {
        const page = await read(...args);
        return { ...page, entries: page.entries.map((entry, index) => index === page.entries.length - 1 ? { ...entry, name } : entry) };
      };
      try {
        await assert.rejects(fs.readdir(fs.root, dh, 0n, 10), { code: "EIO" });
        backing.readdir = read;
        await assert.rejects(fs.readdir(fs.root, dh, 1n, 10), { code: "EINVAL" });
        const page = await fs.readdir(fs.root, dh, 0n, 10);
        assert.equal(page.eof, true);
        assert.deepEqual(page.entries.map(entry => [entry.name, entry.nextOffset]), [[bytes("first"), 1n], [bytes("second"), 2n]]);
      } finally {
        backing.readdir = read;
        await fs.releasedir(fs.root, dh);
        await fs.destroy(); await upper.destroy(); await lower.destroy();
      }
    });
  }
}

for (const stage of ["probe", "empty", "entries", "shadow"] as const) {
  for (const revokedLayer of ["upper", "lower"] as const) {
    if (stage === "shadow" && revokedLayer === "lower") continue;
    test(`overlay directory ${stage} rejects cancellation from ${revokedLayer} without issuing cookies`, async () => {
      const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
      if (stage !== "empty") for (const layer of [lower, upper]) await writeFuseFile(layer, "/shared", bytes("value"));
      const fs = createOverlayFuseFileSystem({ lower, upper });
      const controller = new AbortController();
      const backing = revokedLayer === "upper" ? upper : lower;
      const read = backing.readdir, lookup = backing.lookup;
      const dh = await fs.opendir(fs.root);
      if (stage === "shadow") {
        backing.lookup = async (...args) => {
          const entry = await lookup(...args);
          controller.abort(false);
          return entry;
        };
      } else {
        backing.readdir = async (...args) => {
          const page = await read(...args);
          if ((args[3] === 0) === (stage === "probe")) controller.abort(false);
          return page;
        };
      }
      try {
        await assert.rejects(fs.readdir(fs.root, dh, 0n, stage === "probe" ? 0 : 10, { signal: controller.signal }), reason => reason === false);
        backing.readdir = read; backing.lookup = lookup;
        await assert.rejects(fs.readdir(fs.root, dh, 1n, 10), { code: "EINVAL" });
        const page = await fs.readdir(fs.root, dh, 0n, 10);
        assert.equal(page.eof, true);
        assert.deepEqual(page.entries.map(entry => [entry.name, entry.nextOffset]), stage === "empty" ? [] : [[bytes("shared"), 1n]]);
      } finally {
        backing.readdir = read; backing.lookup = lookup;
        await fs.releasedir(fs.root, dh);
        await fs.destroy(); await upper.destroy(); await lower.destroy();
      }
    });
  }
}

for (const revokedLayer of ["upper", "lower"] as const) {
  test(`overlay retires acquired directories after ${revokedLayer} cancels admission`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const controller = new AbortController();
    const releases = { upper: 0, lower: 0 };
    for (const name of ["upper", "lower"] as const) {
      const layer = name === "upper" ? upper : lower;
      const release = layer.releasedir;
      layer.releasedir = async (...args) => { releases[name]++; await release(...args); };
    }
    const backing = revokedLayer === "upper" ? upper : lower, open = backing.opendir;
    backing.opendir = async (...args) => {
      const dh = await open(...args);
      controller.abort(false);
      return dh;
    };
    try {
      await assert.rejects(fs.opendir(fs.root, { signal: controller.signal }), reason => reason === false);
      assert.deepEqual(releases, { upper: 1, lower: Number(revokedLayer === "lower") });
      backing.opendir = open;
      const dh = await fs.opendir(fs.root);
      await fs.releasedir(fs.root, dh);
      await fs.destroy();
      assert.deepEqual(releases, { upper: 2, lower: 1 + Number(revokedLayer === "lower") });
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

test("overlay resize copies only the retained prefix within upper limits", async () => {
  for (const size of [0, 3, 65537, 131075]) {
    const payload = new Uint8Array(131073).fill(42);
    const lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", payload);
    const upper = createMemoryFuseFileSystem({ maxFileBytes: size });
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const reads: Array<{ offset: bigint; length: number }> = [];
    const read = lower.read;
    lower.read = (ino, fh, offset, length, options) => {
      reads.push({ offset, length });
      return read(ino, fh, offset, length, options);
    };
    try {
      const file = await fs.lookup(fs.root, bytes("file"));
      await fs.setattr!(file.ino, { size: BigInt(size) });
      const copied = Math.min(size, payload.length);
      if (size < payload.length) {
        assert.equal(reads.reduce((sum, { length }) => sum + length, 0), copied);
        assert.ok(reads.every(({ offset, length }) => offset + BigInt(length) <= BigInt(copied)));
      }
      const expected = new Uint8Array(size);
      expected.set(payload.subarray(0, copied));
      assert.deepEqual(await readFuseFile(fs, "/file"), expected);
      assert.deepEqual(await readFuseFile(lower, "/file"), payload);
      await fs.forget(file.ino, 1);
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  }
});

test("overlay resize rejects a changed source even when discarding its suffix", async () => {
  for (const size of [0n, 3n]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const open = lower.open, read = lower.read;
    const writer = { ...lower };
    let changed = false, releases = 0;
    const release = lower.release;
    lower.release = async (...args) => { releases++; await release(...args); };
    lower.open = async (...args) => {
      const fh = await open(...args);
      if (size === 0n && !changed) { changed = true; await writeFuseFile(writer, "/file", bytes("changed")); }
      return fh;
    };
    lower.read = async (...args) => {
      if (size !== 0n && !changed) { changed = true; await writeFuseFile(writer, "/file", bytes("changed")); }
      return read(...args);
    };
    try {
      const file = await fs.lookup(fs.root, bytes("file"));
      await assert.rejects(fs.setattr!(file.ino, { size }), { code: "EAGAIN" });
      await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
      assert.equal(releases, 1);
      assert.deepEqual(await readFuseFile(fs, "/file"), bytes("changed"));
      await fs.forget(file.ino, 1);
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  }
});

test("overlay merges directories and reuses retained lookup identity", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  for (const layer of [lower, upper]) {
    const dir = await layer.mkdir!(layer.root, bytes("dir"), 0o755);
    await layer.forget(dir.ino, 1);
  }
  await writeFuseFile(lower, "/dir/lower", bytes("lower"));
  await writeFuseFile(lower, "/dir/shared", bytes("hidden"));
  await writeFuseFile(upper, "/dir/upper", bytes("upper"));
  await writeFuseFile(upper, "/dir/shared", bytes("visible"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const dir = await fs.lookup(fs.root, bytes("dir")), same = await fs.lookup(fs.root, bytes("dir"));
    assert.equal(dir.ino, same.ino);
    await fs.forget(same.ino, 1);
    const dh = await fs.opendir(dir.ino);
    const names: string[] = [];
    let cookie = 0n;
    for (;;) {
      const page = await fs.readdir(dir.ino, dh, cookie, 1);
      for (const entry of page.entries) {
        assert.notEqual(cookie, entry.nextOffset);
        cookie = entry.nextOffset;
        names.push(new TextDecoder().decode(entry.name));
      }
      if (page.eof) break;
    }
    assert.deepEqual(names.sort(), ["lower", "shared", "upper"]);
    assert.deepEqual(await readFuseFile(fs, "/dir/shared"), bytes("visible"));
    assert.deepEqual(await readFuseFile(fs, "/dir/lower"), bytes("lower"));
    await fs.forget(dir.ino, 1);
    await fs.getattr(dir.ino);
    await fs.releasedir(dir.ino, dh);
    await assert.rejects(fs.getattr(dir.ino), { code: "EBADF" });
    await fs.destroy();
    await lower.getattr(lower.root);
    await upper.getattr(upper.root);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay reads retained layer handles after their names are replaced", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("lower-original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const first = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(first.ino, { access: "read" });
    await fs.forget(first.ino, 1);
    await lower.rename!(lower.root, bytes("file"), lower.root, bytes("moved"));
    await writeFuseFile(upper, "/file", bytes("upper-replacement"));
    const replacement = await fs.lookup(fs.root, bytes("file"));
    assert.notEqual(first.ino, replacement.ino);
    assert.deepEqual(await fs.read(first.ino, fh, 0n, 64), bytes("lower-original"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("upper-replacement"));
    await lower.unlink!(lower.root, bytes("moved"));
    assert.deepEqual(await fs.read(first.ino, fh, 0n, 64), bytes("lower-original"));
    await fs.release(first.ino, fh);
    await assert.rejects(fs.getattr(first.ino), { code: "EBADF" });
    await fs.forget(replacement.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay upper directory hides a lower file at the same name", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/entry", bytes("file"));
  const dir = await upper.mkdir!(upper.root, bytes("entry"), 0o755);
  await upper.forget(dir.ino, 1);
  await writeFuseFile(upper, "/entry/child", bytes("child"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const entry = await fs.lookup(fs.root, bytes("entry"));
    const dh = await fs.opendir(entry.ino);
    const page = await fs.readdir(entry.ino, dh, 0n, 10);
    assert.deepEqual(page.entries.map(entry => new TextDecoder().decode(entry.name)), ["child"]);
    await fs.releasedir(entry.ino, dh);
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay read callbacks can retire the active handle and forget its inode", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const read = lower.read, release = lower.release, forget = lower.forget;
  let releases = 0, forgets = 0;
  let retirement: Promise<void> | undefined;
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(entry.ino, { access: "read" });
    const other = await fs.open(entry.ino, { access: "read" });
    lower.release = async (...args) => {
      await fs.getattr(fs.root);
      releases++;
      return release(...args);
    };
    lower.forget = async (...args) => {
      await fs.getattr(fs.root);
      forgets++;
      return forget(...args);
    };
    lower.read = async (...args) => {
      retirement = fs.release(entry.ino, fh);
      await fs.release(entry.ino, other);
      assert.equal(releases, 1);
      await fs.forget(entry.ino, 1);
      await assert.rejects(fs.read(entry.ino, fh, 0n, 1), { code: "EBADF" });
      return read(...args);
    };
    assert.deepEqual(await fs.read(entry.ino, fh, 0n, 64), bytes("original"));
    await retirement;
    assert.equal(releases, 2);
    assert.equal(forgets, 1);
    await assert.rejects(fs.getattr(entry.ino), { code: "EBADF" });
  } finally {
    lower.read = read; lower.release = release; lower.forget = forget;
    await fs.destroy(); await lower.destroy(); await upper.destroy();
  }
});

test("overlay directory callbacks can retire the active handle and forget its inode", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("dir"), 0o755);
  await lower.forget(created.ino, 1);
  await writeFuseFile(lower, "/dir/file", bytes("data"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const readdir = lower.readdir, releasedir = lower.releasedir, forget = lower.forget;
  let releases = 0, forgets = 0;
  let retirement: Promise<void> | undefined;
  try {
    const dir = await fs.lookup(fs.root, bytes("dir"));
    const dh = await fs.opendir(dir.ino);
    lower.releasedir = async (...args) => { await fs.getattr(fs.root); releases++; return releasedir(...args); };
    lower.forget = async (...args) => { await fs.getattr(fs.root); forgets++; return forget(...args); };
    let called = false;
    lower.readdir = async (...args) => {
      if (args[3] && !called) {
        called = true;
        retirement = fs.releasedir(dir.ino, dh);
        await fs.forget(dir.ino, 1);
        assert.equal(releases, 0);
      }
      return readdir(...args);
    };
    const page = await fs.readdir(dir.ino, dh, 0n, 10);
    await retirement;
    assert.equal(page.eof, true);
    assert.deepEqual(page.entries.map(entry => new TextDecoder().decode(entry.name)), ["file"]);
    assert.equal(releases, 1);
    assert.equal(forgets, 1);
    await assert.rejects(fs.getattr(dir.ino), { code: "EBADF" });
  } finally {
    lower.readdir = readdir; lower.releasedir = releasedir; lower.forget = forget;
    await fs.destroy(); await lower.destroy(); await upper.destroy();
  }
});

test("overlay rejects backing cookie cycles even when every lower entry is shadowed", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/shared", bytes("upper"));
  const readdir = lower.readdir;
  let calls = 0;
  lower.readdir = async (...args) => {
    if (!args[3]) return readdir(...args);
    if (++calls > 16) throw new Error("fixture traversal limit");
    return { entries: [{ name: bytes("shared"), type: "file", nextOffset: args[2] === 3n ? 1n : args[2] + 1n }], eof: false };
  };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const dh = await fs.opendir(fs.root);
    await assert.rejects(fs.readdir(fs.root, dh, 0n, 10), { code: "EIO" });
    assert.ok(calls < 16);
    await fs.releasedir(fs.root, dh);
  } finally { lower.readdir = readdir; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay copy-up keeps old read handles and preserves source metadata", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const original = new Uint8Array(131_073).fill(120);
  await writeFuseFile(lower, "/file", original);
  const source = await lower.lookup(lower.root, bytes("file"));
  await lower.setattr!(source.ino, { mode: 0o640, atimeNs: 123_000_000n, mtimeNs: 456_000_000n });
  await lower.forget(source.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const old = await fs.open(file.ino, { access: "read" });
    const output = await fs.open(file.ino, { access: "readwrite", writeOperation: "write" });
    const copied = await fs.getattr(file.ino, output);
    assert.equal(copied.mode, 0o100640);
    assert.equal(copied.atimeNs, 123_000_000n);
    assert.equal(copied.mtimeNs, 456_000_000n);
    assert.deepEqual(await fs.read(file.ino, output, 131_070n, 10), bytes("xxx"));
    assert.equal(await fs.write!(file.ino, output, 0n, bytes("new")), 3);
    assert.deepEqual(await fs.read(file.ino, old, 0n, 3), bytes("xxx"));
    assert.deepEqual(await fs.read(file.ino, output, 0n, 3), bytes("new"));
    assert.deepEqual(await readFuseFile(lower, "/file"), original);
    await fs.release(file.ino, old); await fs.release(file.ino, output); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay refuses to split a lower hardlink group during copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const source = await lower.lookup(lower.root, bytes("file"));
  const alias = await lower.link!(source.ino, lower.root, bytes("alias"));
  await lower.forget(source.ino, 1); await lower.forget(alias.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.open(file.ino, { access: "write", writeOperation: "write" }), { code: "ENOTSUP" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(lower, "/alias"), bytes("original"));
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay copy-up reuses its retained inode on subsequent and racing lookup", async () => {
  for (const racing of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const lookup = lower.lookup;
    try {
      const first = await fs.lookup(fs.root, bytes("file"));
      const copy = async () => {
        const fh = await fs.open(first.ino, { access: "write", writeOperation: "write" });
        await fs.write!(first.ino, fh, 0n, bytes("new"));
        await fs.release(first.ino, fh);
      };
      if (racing) {
        lower.lookup = async (...args) => {
          lower.lookup = lookup;
          const entry = await lookup(...args);
          await copy();
          return entry;
        };
      } else await copy();
      const same = await fs.lookup(fs.root, bytes("file"));
      assert.equal(same.ino, first.ino, `racing=${racing}`);
      const fh = await fs.open(same.ino, { access: "read" });
      assert.deepEqual(await fs.read(same.ino, fh, 0n, 3), bytes("new"));
      await fs.release(same.ino, fh); await fs.forget(first.ino, 2);
    } finally { lower.lookup = lookup; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay rejects a writable directory open before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("dir"), 0o755);
  await lower.forget(created.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const dir = await fs.lookup(fs.root, bytes("dir"));
    await assert.rejects(fs.open(dir.ino, { access: "write", writeOperation: "write" }), { code: "EISDIR" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
    await fs.forget(dir.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay lookup during upper commit returns retry without splitting identity", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const publish = upper.publish!;
  try {
    const first = await fs.lookup(fs.root, bytes("file"));
    upper.publish = async (...args) => {
      const published = await publish(...args);
      await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "EAGAIN" });
      return published;
    };
    const fh = await fs.open(first.ino, { access: "write", writeOperation: "write" });
    const same = await fs.lookup(fs.root, bytes("file"));
    assert.equal(same.ino, first.ino);
    await fs.release(first.ino, fh); await fs.forget(first.ino, 2);
  } finally { upper.publish = publish; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay checks every copy-up parent before acquiring the source", async () => {
  for (const denyGrandparent of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const a = await lower.mkdir!(lower.root, bytes("a"), 0o755);
    const b = await lower.mkdir!(a.ino, bytes("b"), 0o755);
    await writeFuseFile(lower, "/a/b/file", bytes("original"));
    await lower.setattr!(denyGrandparent ? a.ino : b.ino, { mode: 0o555 });
    await lower.forget(a.ino, 1); await lower.forget(b.ino, 1);
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const open = lower.open;
    let acquisitions = 0;
    lower.open = async (...args) => { acquisitions++; return open(...args); };
    try {
      const first = await fs.lookup(fs.root, bytes("a"));
      const second = await fs.lookup(first.ino, bytes("b"));
      const file = await fs.lookup(second.ino, bytes("file"));
      const admission = await fs.access(file.ino, 2).then(() => undefined, (error: unknown) => error);
      await assert.rejects(fs.open(file.ino, { access: "write", writeOperation: "write" }), { code: "EACCES" });
      assert.equal(acquisitions, 0);
      await assert.rejects(upper.lookup(upper.root, bytes("a")), { code: "ENOENT" });
      assert.equal((admission as { code?: string } | undefined)?.code, "EACCES");
      await fs.access(file.ino, 4);
      await fs.forget(file.ino, 1); await fs.forget(second.ino, 1); await fs.forget(first.ino, 1);
    } finally { lower.open = open; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});


test("overlay mkdir copies its parent and invalidates existing directory handles", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("parent"), 0o755);
  await lower.forget(created.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    const dh = await fs.opendir(parent.ino);
    const child = await fs.mkdir!(parent.ino, bytes("child"), 0o700);
    assert.equal(child.attr.mode, 0o40700);
    const same = await fs.lookup(parent.ino, bytes("child"));
    assert.equal(child.ino, same.ino);
    await assert.rejects(fs.readdir(parent.ino, dh, 0n, 10), { code: "EAGAIN" });
    await fs.releasedir(parent.ino, dh);
    const original = await lower.lookup(lower.root, bytes("parent"));
    await assert.rejects(lower.lookup(original.ino, bytes("child")), { code: "ENOENT" });
    await lower.forget(original.ino, 1);
    await fs.forget(child.ino, 2); await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay mkdir rejects a stale lower ancestor before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("parent"), 0o755);
  await lower.forget(created.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    await lower.rename!(lower.root, bytes("parent"), lower.root, bytes("moved"));
    await assert.rejects(fs.mkdir!(parent.ino, bytes("child"), 0o755, {
      ancestors: [{ parent: fs.root, name: bytes("parent"), ino: parent.ino }],
    }), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink copies parent, preserves target and invalidates directory", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const original = await lower.mkdir!(lower.root, bytes("parent"), 0o755);
  await lower.forget(original.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    const dh = await fs.opendir(parent.ino);
    const link = await fs.symlink!(parent.ino, bytes("link"), bytes("../missing/target"));
    assert.deepEqual(await fs.readlink(link.ino), bytes("../missing/target"));
    const same = await fs.lookup(parent.ino, bytes("link"));
    assert.equal(same.ino, link.ino);
    await assert.rejects(fs.readdir(parent.ino, dh, 0n, 10), { code: "EAGAIN" });
    await fs.releasedir(parent.ino, dh);
    const source = await lower.lookup(lower.root, bytes("parent"));
    await assert.rejects(lower.lookup(source.ino, bytes("link")), { code: "ENOENT" });
    await lower.forget(source.ino, 1);
    await fs.forget(link.ino, 2); await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink refuses existing lower entries", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/exists", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await assert.rejects(fs.symlink!(fs.root, bytes("exists"), bytes("target")), { code: "EEXIST" });
    assert.deepEqual(await readFuseFile(fs, "/exists"), bytes("original"));
    await assert.rejects(upper.lookup(upper.root, bytes("exists")), { code: "ENOENT" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink refuses a lower entry created while upper is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const symlink = upper.symlink!;
  upper.symlink = async (...args) => { enter(); await ready; return symlink(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const pending = fs.symlink!(fs.root, bytes("link"), bytes("target"));
    await entered;
    await writeFuseFile(lower, "/link", bytes("concurrent"));
    release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("link")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/link"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay setattr copies lower and keeps old reader and identity", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino, { access: "read" });
    const stat = await fs.setattr!(file.ino, { size: 3n, mode: 0o600, mtimeNs: 1_234_000_000n }, undefined, { expected: file.attr.revision! });
    assert.equal(stat.size, 3n); assert.equal(stat.mode, 0o100600); assert.equal(stat.mtimeNs, 1_234_000_000n);
    assert.deepEqual(await fs.read(file.ino, fh, 0n, 20), bytes("original"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("ori"));
    assert.deepEqual(await readFuseFile(lower, "/file"), bytes("original"));
    const same = await fs.lookup(fs.root, bytes("file")); assert.equal(same.ino, file.ino);
    await fs.release(file.ino, fh); await fs.forget(file.ino, 2);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay setattr refuses stale revisions and readonly lower resize before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino, { access: "read" });
    await assert.rejects(fs.setattr!(file.ino, { size: 0n }, fh), { code: "EBADF" });
    await writeFuseFile(lower, "/file", bytes("changed"));
    await assert.rejects(fs.setattr!(file.ino, { mode: 0o600 }, undefined, { expected: file.attr.revision! }), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    await fs.release(file.ino, fh); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay setattr updates retained upper handle after unlink", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(file.ino, { access: "readwrite" });
    await fs.forget(file.ino, 1); await upper.unlink!(upper.root, bytes("file"));
    await writeFuseFile(upper, "/file", bytes("replacement"));
    const stat = await fs.setattr!(file.ino, { size: 3n }, fh); assert.equal(stat.size, 3n);
    assert.deepEqual(await fs.read(file.ino, fh, 0n, 20), bytes("ori"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("replacement"));
    await fs.release(file.ino, fh);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay setattr checks lower revision at the upper commit after forget", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => { enter(); await ready; return setattr(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const pending = fs.setattr!(file.ino, { size: 3n, mode: 0o600 }, undefined, { expected: file.attr.revision! });
    await entered; await fs.forget(file.ino, 1); await writeFuseFile(lower, "/file", bytes("changed")); release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    await assert.rejects(fs.getattr(file.ino), { code: "EBADF" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("changed"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay conditional setattr preserves a concurrent upper write after copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const publish = upper.publish!;
  upper.publish = async (...args) => { const result = await publish(...args); await writeFuseFile(upper, "/file", bytes("concurrent")); return result; };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.setattr!(file.ino, { size: 3n }, undefined, { expected: file.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent"));
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay mkdir refuses a lower entry created while upper is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const mkdir = upper.mkdir!;
  upper.mkdir = async (...args) => { enter(); await ready; return mkdir(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const pending = fs.mkdir!(fs.root, bytes("directory"), 0o755);
    await entered;
    await writeFuseFile(lower, "/directory", bytes("concurrent"));
    release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("directory")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/directory"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create copies lower without changing old readers", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const old = await fs.open(file.ino, { access: "read" });
    const created = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "readwrite", expected: file.attr.revision! });
    assert.equal(created.ino, file.ino); assert.equal(created.creation, "opened");
    await fs.append!(created.ino, created.fh, bytes("+new"));
    assert.deepEqual(await fs.read(file.ino, old, 0n, 64), bytes("original"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("original+new"));
    assert.deepEqual(await readFuseFile(lower, "/file"), bytes("original"));
    await fs.release(file.ino, old); await fs.release(created.ino, created.fh); await fs.forget(file.ino, 2);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create checks exclusivity and lower revision before effects", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "wx", access: "write" }), { code: "EEXIST" });
    await writeFuseFile(lower, "/file", bytes("changed"));
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", access: "write", expected: file.attr.revision! }), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create returns a retained writable handle and invalidates directories", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const dh = await fs.opendir(fs.root);
    const created = await fs.create!(fs.root, bytes("new"), { flag: "wx", access: "readwrite", mode: 0o600 });
    assert.equal(created.creation, "created"); assert.equal(created.attr.mode! & 0o7777, 0o600);
    await fs.forget(created.ino, 1); await fs.write!(created.ino, created.fh, 0n, bytes("hello"));
    assert.deepEqual(await fs.read(created.ino, created.fh, 0n, 64), bytes("hello"));
    await assert.rejects(fs.readdir(fs.root, dh, 0n, 10), { code: "EAGAIN" });
    await fs.release(created.ino, created.fh); await fs.releasedir(fs.root, dh);
    assert.deepEqual(await readFuseFile(upper, "/new"), bytes("hello"));
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create refuses a lower entry created while upper is pending", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const create = upper.create!;
  upper.create = async (...args) => { enter(); await ready; return create(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const pending = fs.create!(fs.root, bytes("file"), { flag: "wx", access: "write" });
    await entered; await writeFuseFile(lower, "/file", bytes("concurrent")); release();
    await assert.rejects(pending, { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay conditional create preserves a concurrent upper write after copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const publish = upper.publish!;
  upper.publish = async (...args) => { const result = await publish(...args); await writeFuseFile(upper, "/file", bytes("concurrent")); return result; };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.create!(fs.root, bytes("file"), { flag: "w", access: "write", expected: file.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent")); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay create opens existing upper files in a readonly parent", async () => {
  for (const flag of ["w", "a"] as const) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const parent = await upper.mkdir!(upper.root, bytes("parent"), 0o755);
    await writeFuseFile(upper, "/parent/file", bytes("original"));
    const link = await upper.symlink!(parent.ino, bytes("link"), bytes("file")); await upper.forget(link.ino, 1);
    await upper.setattr!(parent.ino, { mode: 0o555 }); await upper.forget(parent.ino, 1);
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const dir = await fs.lookup(fs.root, bytes("parent"));
      const created = await fs.create!(dir.ino, bytes("file"), { flag, access: "write" });
      assert.equal(created.creation, flag === "w" ? "truncated" : "opened");
      await fs.release(created.ino, created.fh); await fs.forget(created.ino, 1);
      await assert.rejects(fs.create!(dir.ino, bytes("link"), { flag: "w", access: "write" }), { code: "ELOOP" });
      await assert.rejects(fs.create!(dir.ino, bytes("new"), { flag: "w", access: "write" }), { code: "EACCES" });
      await fs.forget(dir.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay publication replaces lower atomically and keeps old readers", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")); const old = await fs.open(file.ino, { access: "read" });
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); yield bytes(" bytes"); })(), { expected: file.attr.revision!, mode: 0o640 });
    assert.notEqual(published.ino, file.ino);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("new bytes"));
    assert.deepEqual(await fs.read(file.ino, old, 0n, 64), bytes("original"));
    assert.deepEqual(await readFuseFile(lower, "/file"), bytes("original"));
    await fs.release(file.ino, old); await fs.forget(file.ino, 1); await fs.forget(published.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay publication source can create scratch in the same view", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const published = await fs.publish!(fs.root, bytes("output"), (async function* () {
      const scratch = await fs.create!(fs.root, bytes("scratch"), { flag: "wx", access: "write" });
      await fs.release(scratch.ino, scratch.fh); await fs.forget(scratch.ino, 1); yield bytes("published");
    })(), { expected: null });
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("published"));
    assert.deepEqual(await readFuseFile(fs, "/scratch"), bytes("")); await fs.forget(published.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay publication checks lower at commit and preserves intervening write", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () {
      await writeFuseFile(lower, "/file", bytes("concurrent")); yield bytes("replacement");
    })(), { expected: file.attr.revision! }), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent")); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay publication preserves upper identity and failure keeps old bytes", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")); const fh = await fs.open(file.ino, { access: "read" });
    const published = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("new"); })(), { expected: file.attr.revision!, preserveIdentity: true });
    assert.equal(published.ino, file.ino); assert.deepEqual(await fs.read(file.ino, fh, 0n, 64), bytes("new"));
    await assert.rejects(fs.publish!(fs.root, bytes("file"), (async function* () { yield await Promise.reject<Uint8Array>(Error("source failed")); })(), { expected: published.attr.revision! }), /source failed/);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("new")); await fs.release(file.ino, fh); await fs.forget(file.ino, 2);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous file is retained without a directory entry", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.createAnonymous!(fs.root, 0o640);
    assert.equal(file.creation, "created"); assert.equal(file.attr.nlink, 0n); assert.equal(file.attr.mode! & 0o7777, 0o640);
    await fs.write!(file.ino, file.fh, 0n, bytes("private"));
    const dh = await fs.opendir(fs.root);
    assert.deepEqual((await fs.readdir(fs.root, dh, 0n, 10)).entries, []); await fs.releasedir(fs.root, dh);
    await fs.forget(file.ino, 1); assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 64), bytes("private"));
    await fs.setattr!(file.ino, { size: 3n }, file.fh); assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 64), bytes("pri"));
    await fs.release(file.ino, file.fh); await assert.rejects(fs.getattr(file.ino), { code: "EBADF" });
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous creation checks parent and mode before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const created = await lower.mkdir!(lower.root, bytes("parent"), 0o555); await lower.forget(created.ino, 1);
  await writeFuseFile(lower, "/file", bytes("data"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent")), file = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.createAnonymous!(fs.root, 0o10000), { code: "EINVAL" });
    await assert.rejects(fs.createAnonymous!(file.ino, 0o600), { code: "ENOTDIR" });
    await assert.rejects(fs.createAnonymous!(parent.ino, 0o600), { code: "EACCES" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay anonymous cancellation after backing acquisition releases private file", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const cancel = new AbortController(); let releases = 0;
  const create = upper.createAnonymous!, release = upper.release;
  upper.createAnonymous = async (...args) => { const file = await create(...args); cancel.abort(); return file; };
  upper.release = async (...args) => { releases++; await release(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await assert.rejects(fs.createAnonymous!(fs.root, 0o600, { signal: cancel.signal }), { name: "AbortError" });
    assert.equal(releases, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink publication replaces lower and keeps retained target", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const link = await lower.symlink!(lower.root, bytes("link"), bytes("before")); await lower.forget(link.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const before = await fs.lookup(fs.root, bytes("link"));
    const after = await fs.publishSymlink!(fs.root, bytes("link"), bytes("after"), { expected: before.attr.revision! });
    assert.notEqual(before.ino, after.ino); assert.deepEqual(await fs.readlink(before.ino), bytes("before")); assert.deepEqual(await fs.readlink(after.ino), bytes("after"));
    const current = await fs.lookup(fs.root, bytes("link")); assert.equal(current.ino, after.ino);
    await assert.rejects(fs.publishSymlink!(fs.root, bytes("link"), bytes("stale"), { expected: before.attr.revision! }), { code: "EAGAIN" });
    await fs.forget(before.ino, 1); await fs.forget(after.ino, 2);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink publication checks target before copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const dir = await lower.mkdir!(lower.root, bytes("parent"), 0o755); await lower.forget(dir.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    for (const target of [bytes(""), bytes("invalid\0target")]) await assert.rejects(fs.publishSymlink!(parent.ino, bytes("link"), target, { expected: null }), { code: "EINVAL" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" }); await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay symlink publication checks lower revision at the upper commit", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => enter = resolve), ready = new Promise<void>(resolve => release = resolve);
  const publish = upper.publishSymlink!;
  upper.publishSymlink = async (...args) => { enter(); await ready; return publish(...args); };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const pending = fs.publishSymlink!(fs.root, bytes("file"), bytes("target"), { expected: file.attr.revision! });
    await entered; await fs.forget(file.ino, 1); await writeFuseFile(lower, "/file", bytes("concurrent")); release();
    await assert.rejects(pending, { code: "EAGAIN" }); await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("concurrent"));
  } finally { release(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay hardlinks copy lower and share upper file identity", async () => {
  for (const inUpper of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(inUpper ? upper : lower, "/source", bytes("before"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const source = await fs.lookup(fs.root, bytes("source"));
      assert.equal(typeof fs.link, "function", "overlay hardlink operation required");
      const linked = await fs.link!(source.ino, fs.root, bytes("linked"));
      assert.equal(linked.attr.nlink, 2n);
      await writeFuseFile(fs, "/linked", bytes("after"));
      assert.deepEqual(await readFuseFile(fs, "/source"), bytes("after"));
      if (!inUpper) assert.deepEqual(await readFuseFile(lower, "/source"), bytes("before"));
      await fs.forget(source.ino, 1); await fs.forget(linked.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay hardlinks publish anonymous files and symlinks without following", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const privateFile = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write(privateFile.ino, privateFile.fh, 0n, bytes("private"));
    assert.equal(typeof fs.link, "function", "overlay hardlink operation required");
    const named = await fs.link!(privateFile.ino, fs.root, bytes("named"));
    assert.equal(named.attr.nlink, 1n);
    await fs.forget(privateFile.ino, 1); await fs.release(privateFile.ino, privateFile.fh);
    assert.deepEqual(await readFuseFile(fs, "/named"), bytes("private"));
    const symbolic = await fs.symlink!(fs.root, bytes("symbolic"), bytes("missing"));
    const alias = await fs.link!(symbolic.ino, fs.root, bytes("alias"));
    assert.equal(alias.attr.type, "symlink");
    assert.deepEqual(await fs.readlink(alias.ino), bytes("missing"));
    for (const entry of [named, symbolic, alias]) await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay unlink hides lower and keeps retained readers", async () => {
  for (const inUpper of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("lower"));
    if (inUpper) await writeFuseFile(upper, "/file", bytes("upper"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const file = await fs.lookup(fs.root, bytes("file"));
      const fh = await fs.open(file.ino, { access: "read" });
      const receipt = await fs.unlink!(fs.root, bytes("file"), { expected: file.attr.revision, returnReceipt: true });
      assert.equal(receipt?.entry.nlink, 0n);
      await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" });
      await fs.forget(file.ino, 1);
      assert.deepEqual(await fs.read(file.ino, fh, 0n, 64), bytes(inUpper ? "upper" : "lower")); await fs.release(file.ino, fh);
      await writeFuseFile(fs, "/file", bytes("new")); assert.deepEqual(await readFuseFile(fs, "/file"), bytes("new"));
      await fs.unlink!(fs.root, bytes("file")); await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(lower, "/file"), bytes("lower"));
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay publication cannot restore a lower name unlinked by its producer", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("data"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const source = async function* () { await fs.unlink!(fs.root, bytes("file")); yield bytes("replacement"); };
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), { expected: file.attr.revision! }), { code: "EAGAIN" });
    await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" }); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay removed lower inode cannot resurrect after replacement is unlinked", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const original = await fs.lookup(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("file")); await writeFuseFile(fs, "/file", bytes("replacement")); await fs.unlink!(fs.root, bytes("file"));
    await assert.rejects(fs.open(original.ino, { access: "write" }), { code: "ENOENT" });
    await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" }); await fs.forget(original.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay directory receipts track namespace and backing changes", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const before = await fs.getattr(fs.root); assert.ok(before.revision);
    assert.equal(before.revision, (await fs.getattr(fs.root)).revision);
    await writeFuseFile(fs, "/file", bytes("data"));
    const after = await fs.getattr(fs.root); assert.notEqual(before.revision, after.revision);
    const receipt = await fs.unlink!(fs.root, bytes("file"), { returnReceipt: true });
    const removed = await fs.getattr(fs.root); assert.notEqual(after.revision, removed.revision); assert.equal(receipt?.parent.revision, removed.revision);
    await writeFuseFile(upper, "/external", bytes("data"));
    assert.notEqual(removed.revision, (await fs.getattr(fs.root)).revision);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay directory metadata maps qualified receipts and refuses foreign views", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), otherUpper = createMemoryFuseFileSystem();
  const directory = await lower.mkdir!(lower.root, bytes("dir"), 0o755); await lower.forget(directory.ino, 1);
  const first = createOverlayFuseFileSystem({ lower, upper }), second = createOverlayFuseFileSystem({ lower, upper: otherUpper });
  try {
    const dir = await first.lookup(first.root, bytes("dir")), foreign = await second.lookup(second.root, bytes("dir"));
    assert.ok(dir.attr.revision); assert.notEqual(dir.attr.revision, foreign.attr.revision);
    await assert.rejects(first.setattr!(dir.ino, { mode: 0o700 }, undefined, { expected: foreign.attr.revision }), { code: "EAGAIN" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
    const updated = await first.setattr!(dir.ino, { mode: 0o700 }, undefined, { expected: dir.attr.revision }); assert.notEqual(updated.revision, dir.attr.revision);
    await assert.rejects(first.setattr!(dir.ino, { mode: 0o700 }, undefined, { expected: dir.attr.revision }), { code: "EAGAIN" });
    await first.forget(dir.ino, 1); await second.forget(foreign.ino, 1);
  } finally { await first.destroy(); await second.destroy(); await lower.destroy(); await upper.destroy(); await otherUpper.destroy(); }
});

test("overlay rmdir removes merged empty directory and recreation is opaque", async () => {
  for (const inUpper of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const lowDir = await lower.mkdir!(lower.root, bytes("dir"), 0o755); await lower.forget(lowDir.ino, 1);
    if (inUpper) { const highDir = await upper.mkdir!(upper.root, bytes("dir"), 0o755); await upper.forget(highDir.ino, 1); }
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const dir = await fs.lookup(fs.root, bytes("dir"));
      const receipt = await fs.rmdir!(fs.root, bytes("dir"), { expected: dir.attr.revision, returnReceipt: true });
      assert.equal(receipt?.entry.nlink, 0n); assert.equal(receipt?.parent.revision, (await fs.getattr(fs.root)).revision);
      await assert.rejects(fs.lookup(fs.root, bytes("dir")), { code: "ENOENT" });
      await writeFuseFile(lower, "/dir/later", bytes("hidden"));
      const recreated = await fs.mkdir!(fs.root, bytes("dir"), 0o700);
      const dh = await fs.opendir(recreated.ino); assert.deepEqual((await fs.readdir(recreated.ino, dh, 0n, 10)).entries, []); await fs.releasedir(recreated.ino, dh);
      await assert.rejects(fs.lookup(recreated.ino, bytes("later")), { code: "ENOENT" });
      await fs.rmdir!(fs.root, bytes("dir")); await assert.rejects(fs.lookup(fs.root, bytes("dir")), { code: "ENOENT" });
      await fs.forget(dir.ino, 1); await fs.forget(recreated.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay rmdir checks merged emptiness and ignores whiteouted children", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const directory = await lower.mkdir!(lower.root, bytes("dir"), 0o755); await lower.forget(directory.ino, 1);
  await writeFuseFile(lower, "/dir/file", bytes("data"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const dir = await fs.lookup(fs.root, bytes("dir"));
    await assert.rejects(fs.rmdir!(fs.root, bytes("dir")), { code: "ENOTEMPTY" });
    await assert.rejects(upper.lookup(upper.root, bytes("dir")), { code: "ENOENT" });
    await fs.unlink!(dir.ino, bytes("file"));
    await assert.rejects(fs.rmdir!(fs.root, bytes("dir"), { expected: dir.attr.revision }), { code: "EAGAIN" });
    const current = await fs.getattr(dir.ino);
    await fs.rmdir!(fs.root, bytes("dir"), { expected: current.revision });
    await assert.rejects(fs.lookup(fs.root, bytes("dir")), { code: "ENOENT" }); await fs.forget(dir.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay rmdir matches merged permission error precedence", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const parent = await lower.mkdir!(lower.root, bytes("parent"), 0o755);
  const dir = await lower.mkdir!(parent.ino, bytes("dir"), 0o755); await lower.forget(dir.ino, 1);
  await writeFuseFile(lower, "/parent/dir/file", bytes("data"));
  await lower.setattr!(parent.ino, { mode: 0o555 }); await lower.forget(parent.ino, 1);
  const sealed = await lower.mkdir!(lower.root, bytes("sealed"), 0o300); await lower.forget(sealed.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.lookup(fs.root, bytes("parent"));
    await assert.rejects(fs.rmdir!(parent.ino, bytes("dir")), { code: "ENOTEMPTY" });
    await assert.rejects(upper.lookup(upper.root, bytes("parent")), { code: "ENOENT" });
    await fs.rmdir!(fs.root, bytes("sealed"));
    await assert.rejects(fs.lookup(fs.root, bytes("sealed")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});


test("overlay rename moves retained file and preserves old readers", async () => {
  for (const inUpper of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/source", bytes("source")); await writeFuseFile(lower, "/target", bytes("target"));
    if (inUpper) await writeFuseFile(upper, "/source", bytes("source"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const source = await fs.lookup(fs.root, bytes("source")), target = await fs.lookup(fs.root, bytes("target"));
      const oldSource = await fs.open(source.ino, { access: "read" }), oldTarget = await fs.open(target.ino, { access: "read" });
      await fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"));
      await assert.rejects(fs.lookup(fs.root, bytes("source")), { code: "ENOENT" });
      const moved = await fs.lookup(fs.root, bytes("target")); assert.equal(moved.ino, source.ino);
      assert.deepEqual(await readFuseFile(fs, "/target"), bytes("source"));
      assert.deepEqual(await fs.read(source.ino, oldSource, 0n, 64), bytes("source")); assert.deepEqual(await fs.read(target.ino, oldTarget, 0n, 64), bytes("target"));
      await fs.unlink!(fs.root, bytes("target")); await assert.rejects(fs.lookup(fs.root, bytes("target")), { code: "ENOENT" });
      assert.deepEqual(await readFuseFile(lower, "/source"), bytes("source"));
      await fs.release(source.ino, oldSource); await fs.release(target.ino, oldTarget); await fs.forget(source.ino, 2); await fs.forget(target.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay rename moves symlinks without following and refuses noReplace", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const source = await lower.symlink!(lower.root, bytes("source"), bytes("missing")); await lower.forget(source.ino, 1);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await fs.rename!(fs.root, bytes("source"), fs.root, bytes("renamed"));
    const named = await fs.lookup(fs.root, bytes("renamed")); assert.deepEqual(await fs.readlink(named.ino), bytes("missing"));
    const alias = await fs.link!(named.ino, fs.root, bytes("alias"));
    await assert.rejects(fs.rename!(fs.root, bytes("renamed"), fs.root, bytes("alias"), { noReplace: true }), { code: "EEXIST" });
    const retained = await fs.lookup(fs.root, bytes("renamed")); assert.deepEqual(await fs.readlink(retained.ino), bytes("missing"));
    await fs.forget(retained.ino, 1); await fs.forget(named.ino, 1); await fs.forget(alias.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});


test("overlay materializes implicit directories without changing retained identity", async () => {
  for (const inUpper of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), implicit = inUpper ? upper : lower;
    const dir = await implicit.mkdir!(implicit.root, bytes("dir"), 0o750); await implicit.forget(dir.ino, 1); await writeFuseFile(implicit, "/dir/file", bytes("data"));
    const lookup = implicit.lookup, getattr = implicit.getattr, mkdir = implicit.mkdir!;
    let isImplicit = true;
    implicit.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, implicitDirectory: entry.attr.type === "directory" && isImplicit } }; };
    implicit.getattr = async (...args) => { const attr = await getattr(...args); return { ...attr, implicitDirectory: attr.type === "directory" && isImplicit }; };
    implicit.mkdir = async (...args) => {
      if (args[3]?.materialize && isImplicit) { const entry = await lookup(args[0], args[1]); isImplicit = false; return entry; }
      return mkdir(...args);
    };
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const before = await fs.lookup(fs.root, bytes("dir")); assert.equal(before.attr.implicitDirectory, true);
      const materialized = await fs.mkdir!(fs.root, bytes("dir"), 0o700, { materialize: true });
      assert.equal(materialized.ino, before.ino); assert.ok(!materialized.attr.implicitDirectory); assert.equal(materialized.attr.mode! & 0o7777, 0o750);
      assert.notEqual(materialized.attr.revision, before.attr.revision); assert.deepEqual(await readFuseFile(fs, "/dir/file"), bytes("data"));
      assert.equal(isImplicit, !inUpper);
      const again = await fs.mkdir!(fs.root, bytes("dir"), 0o700, { materialize: true }); assert.equal(again.ino, before.ino); assert.equal(again.attr.revision, materialized.attr.revision);
      await fs.forget(before.ino, 3);
    } finally { implicit.lookup = lookup; implicit.getattr = getattr; implicit.mkdir = mkdir; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});


test("overlay upper-only removals leave later lower names visible", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(); await writeFuseFile(upper, "/source", bytes("upper"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    await fs.rename!(fs.root, bytes("source"), fs.root, bytes("target")); await fs.unlink!(fs.root, bytes("target"));
    for (const path of ["/source", "/target"]) { await writeFuseFile(lower, path, bytes("later")); assert.deepEqual(await readFuseFile(fs, path), bytes("later")); }
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay upper unlink guards lower absence before skipping whiteout", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(); await writeFuseFile(upper, "/file", bytes("upper"));
  const fs = createOverlayFuseFileSystem({ lower, upper }), unlink = upper.unlink!;
  upper.unlink = async (...args) => { await writeFuseFile(lower, "/file", bytes("concurrent")); return unlink(...args); };
  try {
    await assert.rejects(fs.unlink!(fs.root, bytes("file")), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("upper")); assert.deepEqual(await readFuseFile(lower, "/file"), bytes("concurrent"));
  } finally { upper.unlink = unlink; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay rename materializes merged tree without resurrecting hidden children", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  for (const layer of [lower, upper]) {
    const source = await layer.mkdir!(layer.root, bytes("source"), 0o755);
    if (layer === lower) { const nested = await layer.mkdir!(source.ino, bytes("nested"), 0o755); await layer.forget(nested.ino, 1); }
    await layer.forget(source.ino, 1);
  }
  await writeFuseFile(lower, "/source/nested/file", bytes("lower"));
  await writeFuseFile(lower, "/source/deleted", bytes("hidden"));
  await writeFuseFile(upper, "/source/upper", bytes("upper"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const source = await fs.lookup(fs.root, bytes("source"));
    const nested = await fs.lookup(source.ino, bytes("nested"));
    const child = await fs.lookup(nested.ino, bytes("file"));
    await fs.unlink!(source.ino, bytes("deleted"));
    await fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"));
    await assert.rejects(fs.lookup(fs.root, bytes("source")), { code: "ENOENT" });
    const target = await fs.lookup(fs.root, bytes("target"));
    assert.equal(target.ino, source.ino);
    assert.equal((await fs.lookup(target.ino, bytes("nested"))).ino, nested.ino);
    assert.equal((await fs.lookup(nested.ino, bytes("file"))).ino, child.ino);
    await assert.rejects(fs.lookup(target.ino, bytes("deleted")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/target/nested/file"), bytes("lower"));
    assert.deepEqual(await readFuseFile(fs, "/target/upper"), bytes("upper"));
    await writeFuseFile(lower, "/source/nested/file", bytes("later"));
    assert.deepEqual(await readFuseFile(fs, "/target/nested/file"), bytes("lower"));
    await fs.forget(child.ino, 2); await fs.forget(nested.ino, 2); await fs.forget(source.ino, 2);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay merged rename rolls back copies and preserves concurrent writers", async () => {
  for (const action of ["cancel", "lower_write", "lower_child", "target", "upper_write"]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    for (const layer of [lower, upper]) { const dir = await layer.mkdir!(layer.root, bytes("source"), 0o755); await layer.forget(dir.ino, 1); }
    await writeFuseFile(lower, "/source/file", bytes("original"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const abort = new AbortController();
    const rename = upper.rename!.bind(upper);
    upper.rename = async (...args) => {
      assert.deepEqual(await readFuseFile(upper, "/source/file"), bytes("original"));
      if (action === "lower_write") await writeFuseFile(lower, "/source/file", bytes("concurrent"));
      else if (action === "lower_child") await writeFuseFile(lower, "/source/new", bytes("concurrent"));
      else if (action === "target") { const dir = await lower.mkdir!(lower.root, bytes("target"), 0o755); await lower.forget(dir.ino, 1); }
      else if (action === "upper_write") { await writeFuseFile(upper, "/source/file", bytes("writer")); abort.abort(); }
      else abort.abort();
      return rename(...args);
    };
    try {
      await assert.rejects(fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"), { signal: abort.signal }), action === "cancel" || action === "upper_write" ? { name: "AbortError" } : { code: "EAGAIN" });
      if (action === "upper_write") assert.deepEqual(await readFuseFile(upper, "/source/file"), bytes("writer"));
      else await assert.rejects(readFuseFile(upper, "/source/file"), { code: "ENOENT" });
      await assert.rejects(upper.lookup(upper.root, bytes("target")), { code: "ENOENT" });
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});


test("overlay rename does not read upper-only subtrees", async () => {
  for (const merged of [false, true]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const source = await upper.mkdir!(upper.root, bytes("source"), 0o755);
    const privateDir = await upper.mkdir!(source.ino, bytes("private"), 0o000);
    await upper.forget(privateDir.ino, 1); await upper.forget(source.ino, 1);
    if (merged) { const dir = await lower.mkdir!(lower.root, bytes("source"), 0o755); await lower.forget(dir.ino, 1); }
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      await fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"));
      const target = await upper.lookup(upper.root, bytes("target"));
      const privateDir = await upper.lookup(target.ino, bytes("private"));
      assert.equal(privateDir.attr.mode! & 0o7777, 0);
      await upper.forget(privateDir.ino, 1); await upper.forget(target.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay owned cleanup removes upper entries and hides borrowed lower trees", async () => {
  for (const kind of ["create", "publish", "mkdir", "prepare"]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    if (kind === "prepare") {
      const dir = await lower.mkdir!(lower.root, bytes("owned"), 0o755); await lower.forget(dir.ino, 1);
      await writeFuseFile(lower, "/owned/file", bytes("lower"));
    } else if (kind === "create" || kind === "publish") await writeFuseFile(lower, "/owned", bytes("lower"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      let entry, cleanup;
      if (kind === "prepare") { entry = await fs.lookup(fs.root, bytes("owned")); cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("owned"), entry.ino); }
      else if (kind === "mkdir") { entry = await fs.mkdir!(fs.root, bytes("owned"), 0o755, { ownCleanup: true }); cleanup = entry.cleanup; }
      else if (kind === "create") {
        entry = await fs.create!(fs.root, bytes("owned"), { flag: "w", access: "write", ownCleanup: true }); cleanup = entry.cleanup;
        await fs.write!(entry.ino, entry.fh, 0n, bytes("owned")); await fs.release(entry.ino, entry.fh);
      } else {
        const existing = await fs.lookup(fs.root, bytes("owned"));
        entry = await fs.publish!(fs.root, bytes("owned"), (async function* () { yield bytes("owned"); })(), { expected: existing.attr.revision!, ownCleanup: true });
        await fs.forget(existing.ino, 1); cleanup = entry.cleanup;
      }
      assert.ok(cleanup); await fs.checkTreeCleanup!(cleanup, entry.ino);
      await fs.forget(entry.ino, 1); await cleanup.remove(); await cleanup.remove();
      await assert.rejects(fs.lookup(fs.root, bytes("owned")), { code: "ENOENT" });
      await assert.rejects(upper.lookup(upper.root, bytes("owned")), { code: "ENOENT" });
      if (kind !== "mkdir") assert.deepEqual(await readFuseFile(lower, kind === "prepare" ? "/owned/file" : "/owned"), bytes("lower"));
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});

test("overlay cleanup refuses a renamed entry after its old parent is forgotten", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const parent = await fs.mkdir!(fs.root, bytes("work"), 0o755);
    const file = await fs.create!(parent.ino, bytes("file"), { flag: "w", access: "write", ownCleanup: true });
    await fs.write!(file.ino, file.fh, 0n, bytes("owned")); await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    await fs.rename!(parent.ino, bytes("file"), fs.root, bytes("moved")); await fs.forget(parent.ino, 1);
    await assert.rejects(file.cleanup!.remove(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/moved"), bytes("owned"));
    const link = await fs.symlink!(fs.root, bytes("after"), bytes("missing")); await fs.forget(link.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay directory restoration preserves foreign modes and runs on destroy", async () => {
  for (const action of ["restore", "destroy", "foreign"]) {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const dir = await fs.mkdir!(fs.root, bytes("dir"), 0o700, { restoreMode: 0o555 });
      await fs.forget(dir.ino, 1);
      const backing = await upper.lookup(upper.root, bytes("dir"));
      if (action === "foreign") { await upper.setattr!(backing.ino, { mode: 0o600 }); await assert.rejects(dir.modeRestore!.restore(), { code: "EAGAIN" }); }
      else if (action === "restore") { await dir.modeRestore!.restore(); await dir.modeRestore!.restore(); }
      await fs.destroy();
      assert.equal((await upper.getattr(backing.ino)).mode! & 0o7777, action === "foreign" ? 0o600 : 0o555);
      await upper.forget(backing.ino, 1);
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  }
});


for (const replace of [false, true]) test(`overlay restoration retains ancestor guards and caller cleanup (replace=${replace})`, async () => {

    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower, upper });
    try {
      const parent = await fs.mkdir!(fs.root, bytes("work"), 0o755);
      const dir = await fs.mkdir!(parent.ino, bytes("dir"), 0o700, {
        ancestors: [{ parent: fs.root, name: bytes("work"), ino: parent.ino }],
        restoreMode: 0o555, ownCleanup: !replace,
      });
      await fs.forget(dir.ino, 1); await fs.forget(parent.ino, 1);
      if (replace) {
        await upper.rename!(upper.root, bytes("work"), upper.root, bytes("moved"));
        const replacement = await upper.mkdir!(upper.root, bytes("work"), 0o755); await upper.forget(replacement.ino, 1);
        await assert.rejects(dir.modeRestore!.restore(), { code: "EAGAIN" });
      } else {
        await fs.destroy();
        await dir.modeRestore!.restore();
        const work = await upper.lookup(upper.root, bytes("work"));
        const retained = await upper.lookup(work.ino, bytes("dir"));
        assert.equal(retained.attr.mode! & 0o7777, 0o555); await upper.forget(retained.ino, 1);
        await dir.cleanup!.remove();
        await assert.rejects(upper.lookup(work.ino, bytes("dir")), { code: "ENOENT" }); await upper.forget(work.ino, 1);
      }
    } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});


for (const remove of [false, true]) test(`overlay destroy preserves caller cleanup until explicit settlement (remove=${remove})`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.create!(fs.root, bytes("file"), { flag: "wx", ownCleanup: true });
    await fs.write!(file.ino, file.fh, 0n, bytes("owned"));
    await fs.release(file.ino, file.fh); await fs.forget(file.ino, 1);
    await fs.destroy();
    assert.deepEqual(await readFuseFile(upper, "/file"), bytes("owned"));
    if (remove) { await file.cleanup!.remove(); await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" }); }
    else await file.cleanup!.close();
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});


test("overlay renames upper special entries without reading payload", async () => {
  for (const [type, mode] of [["character", 0o020000], ["fifo", 0o010000], ["socket", 0o140000]] as const) {
    for (const inUpper of [false, true]) {
      const provider = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
      await writeFuseFile(provider, "/source", bytes("payload"));
      const describe = (stat: Awaited<ReturnType<typeof provider.getattr>>) => stat.type === "file" ? { ...stat, type, mode: (stat.mode! & 0o7777) | mode } : stat;
      const lookup = provider.lookup, getattr = provider.getattr;
      provider.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: describe(entry.attr) }; };
      provider.getattr = async (...args) => describe(await getattr(...args));
      provider.open = async () => { throw new Error("rename opened a special-file payload"); };
      provider.read = async () => { throw new Error("rename read a special-file payload"); };
      const fs = createOverlayFuseFileSystem(inUpper ? { upper: provider, lower: other } : { upper: other, lower: provider });
      try {
        const before = await fs.lookup(fs.root, bytes("source"));
        const rename = fs.rename!(fs.root, bytes("source"), fs.root, bytes("target"));
        if (inUpper) {
          await rename;
          const after = await fs.lookup(fs.root, bytes("target"));
          assert.equal(after.ino, before.ino); assert.equal(after.attr.type, type); assert.equal(after.attr.mode! & 0o170000, mode);
          await assert.rejects(fs.lookup(fs.root, bytes("source")), { code: "ENOENT" }); await fs.forget(after.ino, 1);
        } else {
          await assert.rejects(rename, { code: "ENOTSUP" });
          await assert.rejects(other.lookup(other.root, bytes("target")), { code: "ENOENT" });
        }
        await fs.forget(before.ino, 1);
      } finally { await fs.destroy(); await provider.destroy(); await other.destroy(); }
    }
  }
});

for (const directory of [false, true]) test(`overlay owned cleanup leaves later lower names visible (directory=${directory})`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const entry = directory ? await fs.mkdir!(fs.root, bytes("owned"), 0o755, { ownCleanup: true })
      : await fs.create!(fs.root, bytes("owned"), { flag: "w", access: "write", ownCleanup: true });
    if ("fh" in entry) await fs.release(entry.ino, entry.fh);
    await fs.forget(entry.ino, 1); await entry.cleanup!.remove();
    await writeFuseFile(lower, "/owned", bytes("later"));
    assert.deepEqual(await readFuseFile(fs, "/owned"), bytes("later"));
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("overlay owned cleanup checks lower absence at backing removal", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), create = upper.create!;
  upper.create = async (...args) => {
    const result = await create(...args), cleanup = result.cleanup!;
    return { ...result, cleanup: { close: () => cleanup.close(), remove: async (options) => {
      await writeFuseFile(lower, "/owned", bytes("concurrent")); await cleanup.remove(options);
    } } };
  };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const entry = await fs.create!(fs.root, bytes("owned"), { flag: "w", access: "write", ownCleanup: true });
    await fs.release(entry.ino, entry.fh); await fs.forget(entry.ino, 1);
    await assert.rejects(entry.cleanup!.remove(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/owned"), new Uint8Array());
    assert.deepEqual(await readFuseFile(lower, "/owned"), bytes("concurrent"));
  } finally { upper.create = create; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const action of ["cleanup", "unlink"]) test(`overlay ${action} retains a marker for a lower without atomic inspection`, async () => {
  const raw = createMemoryFuseFileSystem(), lower = { ...raw }, upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    if (action === "cleanup") {
      const dir = await upper.mkdir!(upper.root, bytes("file"), 0o755); await upper.forget(dir.ino, 1);
      const entry = await fs.lookup(fs.root, bytes("file"));
      const cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("file"), entry.ino); await fs.forget(entry.ino, 1);
      await cleanup.remove();
    } else { await writeFuseFile(upper, "/file", bytes("upper")); await fs.unlink!(fs.root, bytes("file")); }
    await writeFuseFile(raw, "/file", bytes("later"));
    await assert.rejects(fs.lookup(fs.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(raw, "/file"), bytes("later"));
  } finally { await fs.destroy(); await raw.destroy(); await upper.destroy(); }
});


test("overlay cleanup keeps its marker when a present lower entry changes", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(), create = upper.create!;
  upper.create = async (...args) => {
    const result = await create(...args), cleanup = result.cleanup!;
    return { ...result, cleanup: { close: () => cleanup.close(), remove: async (options) => {
      await writeFuseFile(lower, "/owned", bytes("changed")); await cleanup.remove(options);
    } } };
  };
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const entry = await fs.create!(fs.root, bytes("owned"), { flag: "w", access: "write", ownCleanup: true });
    await fs.release(entry.ino, entry.fh); await fs.forget(entry.ino, 1);
    await writeFuseFile(lower, "/owned", bytes("old"));
    await entry.cleanup!.remove();
    await assert.rejects(fs.lookup(fs.root, bytes("owned")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(lower, "/owned"), bytes("changed"));
  } finally { upper.create = create; await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const action of ["success", "failure", "lower-change", "upper-change", "scratch-failure"]) test(`overlay lower identity publication ${action}`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    async function* source() {
      if (action === "lower-change") await writeFuseFile(lower, "/file", bytes("foreign"));
      if (action === "upper-change") await writeFuseFile(upper, "/file", bytes("foreign"));
      if (action === "scratch-failure") await writeFuseFile(fs, "/scratch", bytes("scratch"));
      if (["failure", "scratch-failure"].includes(action)) throw new Error("producer failed");
      yield bytes("replacement");
    }
    const result = fs.publish!(fs.root, bytes("file"), source(), { expected: file.attr.revision!, preserveIdentity: true });
    if (action === "success") { const published = await result; assert.equal(published.ino, file.ino); await fs.forget(published.ino, 1); }
    else await assert.rejects(result, ["lower-change", "upper-change"].includes(action) ? { code: "EAGAIN" } : /producer failed/);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes(action === "success" ? "replacement" : ["lower-change", "upper-change"].includes(action) ? "foreign" : "original"));
    assert.deepEqual(await readFuseFile(lower, "/file"), bytes(action === "lower-change" ? "foreign" : "original"));
    if (["failure", "lower-change", "scratch-failure"].includes(action)) await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    if (action === "scratch-failure") assert.deepEqual(await readFuseFile(fs, "/scratch"), bytes("scratch"));
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const shared of [false, true]) test(`lower identity publication refuses open or shared lower before consumption (shared=${shared})`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  if (shared) {
    const file = await lower.lookup(lower.root, bytes("file"));
    const alias = await lower.link!(file.ino, lower.root, bytes("alias")); await lower.forget(alias.ino, 1); await lower.forget(file.ino, 1);
  }
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), fh = shared ? undefined : await fs.open(file.ino, { access: "read" });
    async function* source() { throw new Error("input must not be consumed"); yield bytes("bad"); }
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), { expected: file.attr.revision!, preserveIdentity: true }), { code: "ENOTSUP" });
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    if (fh !== undefined) await fs.release(file.ino, fh);
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("pending lower identity publication permits scratch mutations and rolls back on cancellation", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper }), controller = new AbortController();
  try {
    const file = await fs.lookup(fs.root, bytes("file")), started = Promise.withResolvers<void>();
    const source = { [Symbol.asyncIterator]() { return this; }, next() { started.resolve(); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, async return() { return { done: true as const, value: undefined }; } };
    const pending = fs.publish!(fs.root, bytes("file"), source, { expected: file.attr.revision!, preserveIdentity: true, signal: controller.signal });
    await started.promise; await writeFuseFile(fs, "/scratch", bytes("scratch"));
    assert.deepEqual(await readFuseFile(upper, "/file"), bytes("original"));
    controller.abort(new Error("cancelled")); await assert.rejects(pending, /cancelled/);
    await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("original")); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("failed identity publication preserves a concurrently opened writer", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")); let writer;
    async function* source() { writer = await fs.open(file.ino, { access: "write", writeOperation: "write" }); throw new Error("producer failed"); yield bytes("bad"); }
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), { expected: file.attr.revision!, preserveIdentity: true }), /producer failed/);
    assert.ok(writer !== undefined); await fs.write!(file.ino, writer, 0n, bytes("written!")); await fs.release(file.ino, writer);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("written!")); await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const layer of ["lower", "upper"]) for (const backupLayer of ["absent", "lower", "upper"]) test(`overlay backup publication source=${layer} backup=${backupLayer}`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(layer === "lower" ? lower : upper, "/file", bytes("original"));
  if (backupLayer !== "absent") await writeFuseFile(backupLayer === "lower" ? lower : upper, "/backup", bytes("old-backup"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const backup = backupLayer === "absent" ? undefined : await fs.lookup(fs.root, bytes("backup"));
    const entry = await fs.publish!(fs.root, bytes("file"), (async function* () { yield bytes("replacement"); })(), {
      expected: file.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup?.attr.revision ?? null },
    });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("replacement")); assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("original"));
    if (layer === "lower") assert.deepEqual(await readFuseFile(lower, "/file"), bytes("original"));
    await fs.forget(entry.ino, 1); await fs.forget(file.ino, 1); if (backup) await fs.forget(backup.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const action of ["producer", "lower-backup", "upper-backup", "new-backup", "primary"]) test(`overlay backup publication conflict ${action}`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  if (action !== "new-backup") await writeFuseFile(action === "upper-backup" ? upper : lower, "/backup", bytes("old-backup"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const file = await fs.lookup(fs.root, bytes("file")), backup = action === "new-backup" ? undefined : await fs.lookup(fs.root, bytes("backup"));
    async function* source() {
      if (action === "producer") throw new Error("producer failed");
      if (action === "lower-backup") await writeFuseFile(lower, "/backup", bytes("foreign"));
      if (action === "upper-backup") await writeFuseFile(upper, "/backup", bytes("foreign"));
      if (action === "new-backup") await writeFuseFile(fs, "/backup", bytes("foreign"));
      if (action === "primary") await writeFuseFile(fs, "/file", bytes("foreign"));
      yield bytes("replacement");
    }
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source(), { expected: file.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: backup?.attr.revision ?? null } }), action === "producer" ? /producer failed/ : { code: action === "new-backup" ? "EEXIST" : "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes(action === "primary" ? "foreign" : "original"));
    assert.deepEqual(await readFuseFile(fs, "/backup"), bytes(["producer", "primary"].includes(action) ? "old-backup" : "foreign"));
    if (action !== "primary") await assert.rejects(upper.lookup(upper.root, bytes("file")), { code: "ENOENT" });
    await fs.forget(file.ino, 1); if (backup) await fs.forget(backup.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});
