import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test, vi } from "vitest";
import type { FuseFileSystem, FuseCreatedEntry } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const layers: [string, (backing: FuseFileSystem, lower: FuseFileSystem) => FuseFileSystem][] = [
  ["memory", backing => backing],
  ["mount", backing => createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])],
  ["quota", backing => createQuotaFuseFileSystem(backing, { maxBytes: 1024 })],
  ["overlay", (upper, lower) => createOverlayFuseFileSystem({ upper, lower })],
];

describe.each(layers)("%s empty writes", (_name, wrap) => {
  let backing: FuseFileSystem;
  let lower: FuseFileSystem;
  let fs: FuseFileSystem;
  let entry: FuseCreatedEntry;

  beforeEach(async () => {
    vi.spyOn(Date, "now").mockReturnValue(1000);
    backing = createMemoryFuseFileSystem();
    lower = createMemoryFuseFileSystem();
    fs = wrap(backing, lower);
    entry = await fs.create!(fs.root, bytes("file"), { flag: "wx", access: "readwrite" });
    await fs.write!(entry.ino, entry.fh, 0n, bytes("abc"));
    vi.mocked(Date.now).mockReturnValue(2000);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.release(entry.ino, entry.fh);
    await fs.forget(entry.ino, 1);
    await fs.destroy();
    await backing.destroy();
    await lower.destroy();
  });

  test.each([0n, 1n, 3n, 100n])("write at %s preserves contents and all metadata", async offset => {
    const before = await fs.getattr(entry.ino, entry.fh);
    assert.equal(await fs.write!(entry.ino, entry.fh, offset, new Uint8Array()), 0);
    assert.deepEqual(await fs.getattr(entry.ino, entry.fh), before);
    assert.equal((await fs.getattr(entry.ino, entry.fh)).revision, before.revision);
    assert.deepEqual(await fs.read(entry.ino, entry.fh, 0n, 100), bytes("abc"));
  });

  test("append preserves contents, position and all metadata", async () => {
    const before = await fs.getattr(entry.ino, entry.fh);
    assert.deepEqual(await fs.append!(entry.ino, entry.fh, new Uint8Array()), { count: 0, position: 3n });
    assert.deepEqual(await fs.getattr(entry.ino, entry.fh), before);
    assert.equal((await fs.getattr(entry.ino, entry.fh)).revision, before.revision);
    assert.deepEqual(await fs.read(entry.ino, entry.fh, 0n, 100), bytes("abc"));
  });

  test.each([[-1n, "EINVAL"], [9007199254740992n, "EFBIG"]] as const)("write validates offset %s", async (offset, code) => {
    const before = await fs.getattr(entry.ino, entry.fh);
    await assert.rejects(fs.write!(entry.ino, entry.fh, offset, new Uint8Array()), { code });
    assert.deepEqual(await fs.getattr(entry.ino, entry.fh), before);
  });

  for (const operation of ["write", "append"] as const) {
    test(`${operation} validates read-only handles and cancellation`, async () => {
      const before = await fs.getattr(entry.ino, entry.fh);
      const reader = await fs.open(entry.ino, { access: "read" });
      try {
        await assert.rejects(operation === "write"
          ? fs.write!(entry.ino, reader, 0n, new Uint8Array())
          : fs.append!(entry.ino, reader, new Uint8Array()), { code: "EBADF" });
      } finally { await fs.release(entry.ino, reader); }
      const reason = new Error("cancelled empty write");
      const options = { signal: AbortSignal.abort(reason) };
      await assert.rejects(async () => operation === "write"
        ? fs.write!(entry.ino, entry.fh, 0n, new Uint8Array(), options)
        : fs.append!(entry.ino, entry.fh, new Uint8Array(), options), error => error === reason);
      assert.deepEqual(await fs.getattr(entry.ino, entry.fh), before);
    });

    test(`nonempty ${operation} still updates contents and metadata`, async () => {
      const before = await fs.getattr(entry.ino, entry.fh);
      if (operation === "write") assert.equal(await fs.write!(entry.ino, entry.fh, 1n, bytes("Z")), 1);
      else assert.deepEqual(await fs.append!(entry.ino, entry.fh, bytes("Z")), { count: 1, position: 4n });
      const after = await fs.getattr(entry.ino, entry.fh);
      assert.equal(after.atimeNs, before.atimeNs);
      assert.equal(after.mtimeNs, 2000000000n);
      assert.equal(after.ctimeNs, 2000000000n);
      assert.notEqual(after.revision, before.revision);
      assert.notEqual(after.changeVersion, before.changeVersion);
      assert.deepEqual(await fs.read(entry.ino, entry.fh, 0n, 100), bytes(operation === "write" ? "aZc" : "abcZ"));
    });
  }
});
