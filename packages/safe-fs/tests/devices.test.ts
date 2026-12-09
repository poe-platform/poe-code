import { describe, expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { toByteSource } from "../src/contracts/io.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { openFuseFile, readFuseFile, writeFuseFile, readFuseFileStream, readFuseDirectory, statFusePath, realpathFusePath, readlinkFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath, renameFusePath, symlinkFusePath, linkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { bridgeStats, bridgeDirent } from "../src/bridge/stats.js";

const bytes = (value: string) => new TextEncoder().encode(value);

it("publishes a file beneath the filesystem root without replacing the root", async () => {
  const backing = createMemoryFuseFileSystem(), view = createDeviceFuseFileSystem(backing);
  try {
    const entry = await view.publish!(view.root, bytes("data.db"), toByteSource("database"), { expected: null, remove: [] });
    await view.forget(entry.ino, 1);
    expect(await readFuseFile(view, "/data.db")).toEqual(bytes("database"));
    expect((await statFusePath(view, "/")).type).toBe("directory");
  } finally { await view.destroy(); await backing.destroy(); }
});

it("retains device handles and reports character metadata through bridge APIs", async () => {
  const backing = createMemoryFuseFileSystem(), view = createDeviceFuseFileSystem(backing);
  const file = await openFuseFile(view, "/dev/null", { flag: "r" });
  try {
    const stat = await view.getattr(file.ino, file.fh);
    expect(await view.read(file.ino, file.fh, 0n, 10)).toEqual(new Uint8Array());
    expect(await view.read(file.ino, file.fh, 100n, 10)).toEqual(new Uint8Array());
    await expect(view.read(file.ino, file.fh, -1n, 1)).rejects.toMatchObject({ code: "EINVAL" });
    expect(bridgeStats(stat).isCharacterDevice()).toBe(true);
    expect(bridgeStats(stat).isFile()).toBe(false);
    expect(bridgeStats(stat).mode).toBe(0o020666);
    expect(bridgeDirent("null", "/dev", stat.type).isCharacterDevice()).toBe(true);
    await file.release(); await file.release();
    await expect(view.getattr(file.ino, file.fh)).rejects.toMatchObject({ code: "EBADF" });
  } finally { await file.release(); await view.destroy(); await backing.destroy(); }
});

it("preserves backing identity and keeps devices writable above a read-only view", async () => {
  const { backing, view } = await fixture(true);
  const scoped = scopeFuseFileSystem(view, () => {}, new AbortController().signal);
  const readonly = createReadOnlyFuseFileSystem(backing), wrapped = createDeviceFuseFileSystem(readonly);
  try {
    for (const [left, leftPath, right, rightPath, same] of [
      [view, "/ordinary", backing, "/ordinary", true],
      [view, "/dev/null", backing, "/dev/null", false],
      [view, "/dev/null", scoped, "/dev/null", true],
    ] as const) {
      const a = await statFusePath(left, leftPath), b = await statFusePath(right, rightPath);
      expect(a.identityDomain === b.identityDomain && a.dev === b.dev && a.ino === b.ino).toBe(same);
    }
    await writeFuseFile(wrapped, "/dev/null", bytes("discard"));
    await expect(writeFuseFile(wrapped, "/ordinary", bytes("no"))).rejects.toMatchObject({ code: "EROFS" });
    await writeFuseFile(view, "/ordinary", bytes("changed"));
    expect(await readFuseFile(backing, "/ordinary")).toEqual(bytes("changed"));
  } finally { await wrapped.destroy(); await readonly.destroy(); await scoped.destroy(); await view.destroy(); await backing.destroy(); }
});

it("copies both device operands through bounded native reads", async () => {
  const { backing, view } = await fixture(true);
  await writeFuseFile(backing, "/ordinary", new Uint8Array(150000));
  const read = vi.spyOn(backing, "read"), release = vi.spyOn(backing, "release");
  try {
    await writeFuseFile(view, "/dev/null", readFuseFileStream(view, "/ordinary"));
    expect(read.mock.calls.map(call => [call[2], call[3]])).toEqual([[0n, 65536], [65536n, 65536], [131072n, 65536], [150000n, 65536]]);
    expect(release).toHaveBeenCalledTimes(1);
    read.mockClear();
    await writeFuseFile(view, "/empty", readFuseFileStream(view, "/dev/null"));
    await writeFuseFile(view, "/dev/null", readFuseFileStream(view, "/dev/null"));
    await expect(writeFuseFile(view, "/dev/null", readFuseFileStream(view, "/ordinary"), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    expect(read).not.toHaveBeenCalled();
    expect(await readFuseFile(backing, "/empty")).toEqual(new Uint8Array());
    expect(await readFuseFile(backing, "/dev/null")).toEqual(bytes("historical diagnostics"));
  } finally { await view.destroy(); await backing.destroy(); }
});

async function fixture(historical = false) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/ordinary", bytes("ordinary"));
  if (historical) {
    await mkdirFusePath(backing, "/dev");
    await writeFuseFile(backing, "/dev/null", bytes("historical diagnostics"));
    await writeFuseFile(backing, "/dev/sibling", bytes("sibling"));
  }
  const mutations = ["create", "write", "append", "mkdir", "unlink", "rmdir", "rename", "symlink", "link", "setattr"] as const;
  const spies = mutations.map(name => vi.spyOn(backing, name));
  return { backing, view: createDeviceFuseFileSystem(backing), assertUntouched() { for (const spy of spies) expect(spy).not.toHaveBeenCalled(); } };
}

describe("virtual null device", () => {
  for (const historical of [false, true]) it(`masks ${historical ? "historical" : "absent"} storage without reads, writes or quota allocation`, async () => {
    const { backing, view, assertUntouched } = await fixture(historical);

    expect(createDeviceFuseFileSystem(view)).toBe(view);

    for (const path of ["/dev/null", "dev/./null", "//dev//null", "/dev/../dev/null"]) {
      expect(await readFuseFile(view, path)).toEqual(new Uint8Array());
      expect(await realpathFusePath(view, path)).toBe("/dev/null");
      await writeFuseFile(view, path, bytes("discard"));
      await writeFuseFile(view, path, bytes("discard"), { flag: "a" });
      await writeFuseFile(view, path, toByteSource("discard"), { flag: "a" });
      for (const flag of ["wx", "ax"] as const) await expect(writeFuseFile(view, path, bytes("x"), { flag })).rejects.toMatchObject({ code: "EEXIST" });
      expect(await statFusePath(view, path)).toMatchObject({ type: "character", mode: 0o020666, size: 0n, allocatedBytes: 0n });
    }
    assertUntouched();
    if (historical) expect(await readFuseFile(backing, "/dev/null")).toEqual(bytes("historical diagnostics"));
    else await expect(statFusePath(backing, "/dev")).rejects.toMatchObject({ code: "ENOENT" });
  });

  for (const path of ["/dev/null/", "/dev/null/child", "/dev/null/.", "/dev/null/..", "/dev/null/../ordinary"]) it(`rejects device traversal ${path}`, async () => {
    const { view, assertUntouched } = await fixture(true);
    for (const operation of [() => statFusePath(view, path), () => readFuseFile(view, path), () => writeFuseFile(view, path, bytes("x")), () => removeFusePath(view, path, { recursive: true, force: true })]) {
      await expect(operation()).rejects.toMatchObject({ code: "ENOTDIR" });
    }
    assertUntouched();
  });

  it("resolves absolute, relative and parent symlink aliases without exposing historical bytes", async () => {
    const backing = createMemoryFuseFileSystem();
    await symlinkFusePath(backing, "/dev", "/devices");
    await symlinkFusePath(backing, "dev/null", "/alias");
    await symlinkFusePath(backing, "/alias", "/chain");
    const write = vi.spyOn(backing, "write");
    const view = createDeviceFuseFileSystem(backing);
    for (const path of ["/devices/null", "/alias", "/chain"]) {
      await writeFuseFile(view, path, bytes("discard"));
      expect(await statFusePath(view, path)).toMatchObject({ type: "character" });
      expect(await readFuseFile(view, path)).toEqual(new Uint8Array());
    }
    expect(await statFusePath(view, "/alias", { followFinal: false })).toMatchObject({ type: "symlink" });
    expect(await readlinkFusePath(view, "/alias")).toBe("dev/null");
    await expect(statFusePath(view, "/chain/..")).rejects.toMatchObject({ code: "ENOTDIR" });
    await removeFusePath(view, "/alias");
    await expect(statFusePath(backing, "/alias", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(view, "/dev/null")).toEqual(new Uint8Array());
    expect(write).not.toHaveBeenCalled();
  });

  it("protects device and ancestors from removal, replacement and metadata mutation", async () => {
    const { view, assertUntouched } = await fixture(true);
    for (const path of ["/", "/dev", "/dev/null"]) {
      for (const operation of [
        () => removeFusePath(view, path, { force: true, recursive: true }), () => rmdirFusePath(view, path),
        () => renameFusePath(view, path, "/other"), () => renameFusePath(view, "/ordinary", path),
        () => symlinkFusePath(view, "/ordinary", path), () => linkFusePath(view, "/ordinary", path),
        () => linkFusePath(view, path, "/other"), () => setattrFusePath(view, path, { mode: 0 }),
        () => setattrFusePath(view, path, { atimeNs: 1000000n, mtimeNs: 2000000n }), () => setattrFusePath(view, path, { size: 1n }),
      ]) await expect(operation()).rejects.toBeInstanceOf(FsError);
    }
    await expect(mkdirFusePath(view, "/dev/null", { recursive: true })).rejects.toMatchObject({ code: "EEXIST" });
    await mkdirFusePath(view, "/dev", { recursive: true });
    await expect(writeFuseFile(view, "/dev", bytes("x"))).rejects.toMatchObject({ code: "EISDIR" });
    assertUntouched();
  });

  it("classifies null rmdir as ENOTDIR while retaining reserved ancestor protection", async () => {
    const { backing, view, assertUntouched } = await fixture(true);
    await symlinkFusePath(backing, "/dev", "/devices");
    vi.mocked(backing.symlink!).mockClear();
    for (const path of ["/dev/null", "dev/null", "/devices/null", "/dev/null/", "/dev/null/.."]) {
      await expect(rmdirFusePath(view, path)).rejects.toMatchObject({ code: "ENOTDIR" });
    }
    for (const path of ["/", "/dev"]) await expect(rmdirFusePath(view, path)).rejects.toMatchObject({ code: "EBUSY" });
    await expect(removeFusePath(view, "/dev/null")).rejects.toMatchObject({ code: "EBUSY" });
    await expect(renameFusePath(view, "/dev/null", "/other")).rejects.toMatchObject({ code: "EBUSY" });
    assertUntouched();
  });

  it("synthesizes dev, merges siblings, masks historical types and enforces listing admission", async () => {
    const { view } = await fixture();
    expect(await readFuseDirectory(view, "/")).toMatchObject([{ name: bytes("dev"), type: "directory" }, { name: bytes("ordinary"), type: "file" }]);
    const devices = ["null", "zero", "random", "urandom"].map(name => ({ name: bytes(name), type: "character" }));
    expect(await readFuseDirectory(view, "/dev", { maxEntries: 4 })).toMatchObject(devices);
    await expect(readFuseDirectory(view, "/dev", { maxEntries: 0 })).rejects.toMatchObject({ code: "EFBIG" });
    await expect(readFuseDirectory(view, "/", { maxEntries: 1 })).rejects.toMatchObject({ code: "EFBIG" });
    await expect(readFuseDirectory(view, "/dev", { maxEntries: -1 })).rejects.toMatchObject({ code: "EINVAL" });
    const historical = await fixture(true);
    expect(await readFuseDirectory(historical.view, "/dev", { maxEntries: 5 })).toMatchObject([...devices, { name: bytes("sibling"), type: "file" }]);
    vi.spyOn(historical.backing, "readdir").mockImplementation(async (_ino, _dh, offset, maximum) => ({
      entries: [1n, 2n].map(nextOffset => ({ name: bytes("null"), type: "file" as const, nextOffset })).slice(Number(offset), Number(offset) + maximum),
      eof: maximum > 0 && offset + BigInt(maximum) >= 2n,
    }));
    expect(await readFuseDirectory(historical.view, "/dev", { maxEntries: 4 })).toMatchObject(devices);
  });

  for (const path of ["/", "/dev"]) for (const name of ["", ".", "..", "nested/entry", "nul\0entry"]) it(`rejects malformed provider entry ${JSON.stringify(name)} at ${path}`, async () => {
    const { backing, view } = await fixture(true);
    vi.spyOn(backing, "readdir").mockImplementation(async (_ino, _dh, _offset, maximum) => ({
      entries: maximum === 0 ? [] : [{ name: bytes(name), type: "file", nextOffset: 1n }], eof: maximum > 0,
    }));
    await expect(readFuseDirectory(view, path)).rejects.toMatchObject({ code: "EIO" });
  });

  it("does not pass synthetic directory copy sources to backing storage", async () => {
    const { backing, view } = await fixture();
    const read = vi.spyOn(backing, "read");
    await expect(writeFuseFile(view, "/dev/null", readFuseFileStream(view, "/dev"))).rejects.toMatchObject({ code: "EISDIR" });
    expect(read).not.toHaveBeenCalled();
  });

  for (const [path, code] of [["/ordinary/../dev/null", "ENOTDIR"], ["/missing/../dev/null", "ENOENT"]]) {
    it(`preserves native traversal failure before reaching ${path}`, async () => {
      const { backing, view } = await fixture();
      for (const operation of [() => readFuseFile(view, path!), () => statFusePath(view, path!), () => writeFuseFile(view, path!, bytes("x"))]) {
        await expect(operation()).rejects.toMatchObject({ code });
      }
      await symlinkFusePath(backing, path!, "/alias");
      await expect(readFuseFile(view, "/alias")).rejects.toMatchObject({ code });
    });
  }

  it("mutates ordinary symlink entries without mutating their reserved referents", async () => {
    const { backing, view } = await fixture(true);
    await symlinkFusePath(backing, "/dev/null", "/alias");
    await symlinkFusePath(backing, "/dev", "/directory-alias");
    await expect(rmdirFusePath(view, "/alias")).rejects.toMatchObject({ code: "ENOTDIR" });
    await linkFusePath(view, "/alias", "/linked");
    expect(await statFusePath(backing, "/linked", { followFinal: false })).toMatchObject({ type: "symlink" });
    await renameFusePath(view, "/alias", "/moved");
    expect(await readlinkFusePath(backing, "/moved")).toBe("/dev/null");
    await removeFusePath(view, "/moved");
    await renameFusePath(view, "/ordinary", "/linked");
    expect(await readFuseFile(backing, "/linked")).toEqual(bytes("ordinary"));
    await removeFusePath(view, "/directory-alias");
    await symlinkFusePath(backing, "/dev/null", "/write-alias");
    await symlinkFusePath(backing, "/dev", "/parent-alias");
    await writeFuseFile(view, "/write-alias", bytes("discard"));
    await writeFuseFile(backing, "/source", bytes("copy discard"));
    await writeFuseFile(view, "/write-alias", readFuseFileStream(view, "/source"));
    await expect(writeFuseFile(view, "/write-alias", readFuseFileStream(view, "/source"), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(symlinkFusePath(view, "/source", "/write-alias")).rejects.toMatchObject({ code: "EEXIST" });
    for (const operation of [() => removeFusePath(view, "/parent-alias/null"), () => renameFusePath(view, "/source", "/parent-alias/null")]) {
      await expect(operation()).rejects.toMatchObject({ code: "EBUSY" });
    }
    await expect(linkFusePath(view, "/parent-alias/null", "/hardlink")).rejects.toMatchObject({ code: "EPERM" });
    expect(await readFuseFile(backing, "/dev/null")).toEqual(bytes("historical diagnostics"));
    expect(await statFusePath(view, "/dev/null")).toMatchObject({ type: "character" });
  });

  for (const flag of ["w", "a"] as const) it(`supports null descriptor ${flag} streams across interleaved writes without backing mutation`, async () => {
    const { backing, view, assertUntouched } = await fixture(true);

    let returned = 0;
    const source = { [Symbol.asyncIterator]() { let chunks = 0; return {
      async next(): Promise<IteratorResult<Uint8Array>> {
        if (chunks++ === 2) return { done: true, value: undefined };
        await writeFuseFile(view, "/dev/null", bytes("other writer"));
        await writeFuseFile(view, "/dev/null", bytes("append"), { flag: "a" });
        expect(await readFuseFile(view, "/dev/null")).toEqual(new Uint8Array());
        return { done: false, value: bytes("stream chunk") };
      },
      async return(): Promise<IteratorResult<Uint8Array>> { returned++; return { done: true, value: undefined }; },
    }; } };
    await writeFuseFile(view, "/dev/null", source, { flag });
    expect(returned).toBe(1);
    expect(await statFusePath(view, "/dev/null")).toMatchObject({ size: 0n, allocatedBytes: 0n });
    assertUntouched();
    expect(await readFuseFile(backing, "/dev/null")).toEqual(bytes("historical diagnostics"));
  });

  it("retains the null stream target when an ordinary symlink is replaced during consumption", async () => {
    const { backing, view } = await fixture(true);
    await symlinkFusePath(backing, "/dev/null", "/alias");
    await writeFuseFile(view, "/alias", (async function* () {
      yield bytes("discard before replacement");
      await removeFusePath(view, "/alias");
      await symlinkFusePath(view, "/ordinary", "/alias");
      yield bytes("discard after replacement");
    })());
    expect(await readFuseFile(backing, "/ordinary")).toEqual(bytes("ordinary"));
    expect(await readFuseFile(backing, "/dev/null")).toEqual(bytes("historical diagnostics"));
    expect(await readFuseFile(view, "/alias")).toEqual(bytes("ordinary"));
  });
});
