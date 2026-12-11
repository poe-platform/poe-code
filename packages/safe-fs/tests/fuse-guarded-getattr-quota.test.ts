import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem, FuseRevision, FuseStat } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function freshReceipts(fs: FuseFileSystem): FuseFileSystem {
  const receipts = new WeakMap<FuseRevision, FuseRevision>();
  const describe = (attr: FuseStat): FuseStat => {
    if (attr.revision === undefined) return attr;
    const revision = {} as FuseRevision;
    receipts.set(revision, attr.revision);
    return { ...attr, revision };
  };
  return { ...fs,
    async lookup(...args) { const entry = await fs.lookup(...args); return { ...entry, attr: describe(entry.attr) }; },
    async getattr(ino, fh, options = {}) {
      const { expected, ...controls } = options;
      if (expected === undefined) return describe(await fs.getattr(ino, fh, controls));
      const receipt = receipts.get(expected);
      if (receipt === undefined) throw new FsError("EAGAIN");
      return describe(await fs.getattr(ino, fh, { ...controls, expected: receipt }));
    },
  };
}

test("quota charges two retained copies of one proven generation only once with fresh receipts", async () => {
  const { fs: published } = await objectPublicationFixture(true);
  const fs = createQuotaFuseFileSystem(freshReceipts(published), { maxBytes: 17 });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const first = await fs.open(file.ino), second = await fs.open(file.ino), writer = await fs.open(file.ino, { access: "readwrite" });
    await fs.write!(file.ino, writer, 0n, bytes("modified"));
    await fs.flush!(file.ino, writer);
    assert.deepEqual(await fs.read(file.ino, first, 0n, 8), bytes("original"));
    assert.deepEqual(await fs.read(file.ino, second, 0n, 8), bytes("original"));
    const anonymous = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(anonymous.ino, anonymous.fh, 0n, bytes("x"));
    await assert.rejects(fs.append!(anonymous.ino, anonymous.fh, bytes("y")), { code: "ENOSPC" });
    await fs.release(file.ino, first);
    await fs.release(file.ino, second);
    await fs.append!(anonymous.ino, anonymous.fh, bytes("y"));
  } finally { await fs.destroy(); }
});

test("quota retains baseline equivalence when both private handles become dirty", async () => {
  const { fs: published } = await objectPublicationFixture(true);
  const fs = createQuotaFuseFileSystem(freshReceipts(published), { maxBytes: 16 });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const first = await fs.open(file.ino, { access: "readwrite" }), second = await fs.open(file.ino, { access: "readwrite" });
    await fs.write!(file.ino, first, 0n, bytes("first!!!"));
    await fs.write!(file.ino, second, 0n, bytes("second!!"));
    await fs.flush!(file.ino, first);
    assert.deepEqual(await fs.read(file.ino, second, 0n, 8), bytes("second!!"));
    await assert.rejects(fs.flush!(file.ino, second), { code: "EAGAIN" });
    await fs.release(file.ino, second, { discard: true });
  } finally { await fs.destroy(); }
});

test("quota admits new private readers against dirty images and removes discarded writers", async () => {
  const { fs: published } = await objectPublicationFixture(true);
  const fs = createQuotaFuseFileSystem(freshReceipts(published), { maxBytes: 8, maxOpenFiles: 2 });
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const writer = await fs.open(file.ino, { access: "readwrite" });
    await fs.write!(file.ino, writer, 0n, bytes("modified"));
    await assert.rejects(fs.open(file.ino), { code: "ENOSPC" });
    assert.deepEqual(await fs.read(file.ino, writer, 0n, 8), bytes("modified"));
    await fs.release(file.ino, writer, { discard: true });
    const reader = await fs.open(file.ino);
    assert.deepEqual(await fs.read(file.ino, reader, 0n, 8), bytes("original"));
    await fs.release(file.ino, reader);
    await fs.forget(file.ino, 1);
  } finally { await fs.destroy(); }
});
