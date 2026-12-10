import assert from "node:assert/strict";
import { test } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import type { FuseStat } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

const batch = 4 * 1024 * 1024;
function fixture(hint: bigint = BigInt(batch)) {
  const core = createMemoryFuseFileSystem();
  const observed = (attr: FuseStat): FuseStat => ({ ...attr, preferredIoBlockSize: hint });
  const reads: number[] = [], writes: number[] = [];
  const fs = { ...core,
    async getattr(...args: Parameters<typeof core.getattr>) { return observed(await core.getattr(...args)); },
    async create(...args: Parameters<NonNullable<typeof core.create>>) {
      const entry = await core.create!(...args); return { ...entry, attr: observed(entry.attr) };
    },
    async setattr(...args: Parameters<NonNullable<typeof core.setattr>>) { return observed(await core.setattr!(...args)); },
    async read(...args: Parameters<typeof core.read>) { reads.push(args[3]); return core.read(...args); },
    async write(...args: Parameters<NonNullable<typeof core.write>>) { writes.push(args[3].length); return core.write!(...args); },
  };
  return { core, fs, reads, writes };
}

test.each([batch, 2 * batch])("native whole-file I/O uses the acquired regular file's %i-byte transfer hint", async batch => {
  const { core, fs, reads, writes } = fixture(BigInt(batch));
  const bytes = new Uint8Array(batch + 1).fill(7);
  try {
    await writeFuseFile(fs, "/file", bytes);
    assert.deepEqual(writes, [batch, 1]);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes);
    assert.deepEqual(reads, [batch, batch, batch]);
    assert.deepEqual(await readFuseFile(core, "/file"), bytes);
  } finally { await core.destroy(); }
});

test("explicit stream chunks and byte limits override the transfer hint", async () => {
  const { core, fs, reads } = fixture();
  await writeFuseFile(core, "/file", Uint8Array.of(1, 2, 3, 4, 5));
  try {
    const chunks = [];
    for await (const chunk of readFuseFileStream(fs, "/file", { chunkSize: 2 })) chunks.push([...chunk]);
    assert.deepEqual(chunks, [[1, 2], [3, 4], [5]]);
    assert.deepEqual(reads, [2, 2, 2, 2]);
    reads.length = 0;
    assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 5 }), Uint8Array.of(1, 2, 3, 4, 5));
    assert.deepEqual(reads, [6, 1]);
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 4 }), { code: "EFBIG" });
  } finally { await core.destroy(); }
});

test("large transfer hints preserve short-write offsets and settled-prefix cancellation", async () => {
  const { core, fs } = fixture();
  const positions: bigint[] = [];
  let first = true;
  const short = { ...fs, async write(...args: Parameters<NonNullable<typeof core.write>>) {
    positions.push(args[2]);
    if (first) { first = false; args[3] = args[3].subarray(0, 3); }
    return core.write!(...args);
  } };
  const bytes = new Uint8Array(batch + 1).fill(9);
  try {
    await writeFuseFile(short, "/short", bytes);
    assert.deepEqual(positions, [0n, 3n]);
    assert.deepEqual(await readFuseFile(core, "/short"), bytes);
    const controller = new AbortController(), reason = new Error("stop after settled prefix");
    const interrupted = { ...fs, async write(...args: Parameters<NonNullable<typeof core.write>>) {
      const count = await core.write!(...args); controller.abort(reason); return count;
    } };
    await assert.rejects(writeFuseFile(interrupted, "/partial", bytes, { signal: controller.signal }), error => error === reason);
    assert.equal((await readFuseFile(core, "/partial")).length, batch);
  } finally { await core.destroy(); }
});

test("small, invalid, and excessive transfer hints stay bounded without changing defaults", async () => {
  for (const [hint, expected] of [[4096n, 65536], [0n, 65536], [-1n, 65536], [2n ** 64n, 2 * batch]] as const) {
    const { core, fs, reads } = fixture(hint);
    await writeFuseFile(core, "/file", Uint8Array.of(1));
    try { await readFuseFile(fs, "/file"); assert.deepEqual(reads, [expected, expected]); }
    finally { await core.destroy(); }
  }
});

test("hinted reads still follow a live handle beyond its initial size", async () => {
  const { core, fs, reads } = fixture();
  await writeFuseFile(core, "/file", Uint8Array.of(1));
  let grew = false;
  const growing = { ...fs, async openSnapshot() { throw new FsError("ENOTSUP"); }, async read(...args: Parameters<typeof core.read>) {
    const result = await fs.read(...args);
    if (!grew) { grew = true; await writeFuseFile(core, "/file", Uint8Array.of(2), { flag: "a" }); }
    return result;
  } };
  try {
    assert.deepEqual(await readFuseFile(growing, "/file"), Uint8Array.of(1, 2));
    assert.deepEqual(reads, [batch, batch, batch]);
  } finally { await core.destroy(); }
});


test("hinted append preserves short counts and producer failure prefixes", async () => {
  const { core, fs } = fixture();
  const sizes: number[] = [];
  const append = { ...fs, async append(...args: Parameters<NonNullable<typeof core.append>>) {
    sizes.push(args[2].length);
    if (sizes.length === 1) args[2] = args[2].subarray(0, 3);
    return core.append!(...args);
  } };
  const bytes = new Uint8Array(batch + 1).fill(4);
  try {
    await writeFuseFile(append, "/append", bytes, { flag: "a" });
    assert.deepEqual(sizes, [batch, batch - 2]);
    assert.deepEqual(await readFuseFile(core, "/append"), bytes);
    const failure = new Error("producer stopped");
    async function* source() { yield Uint8Array.of(8, 9); throw failure; }
    await assert.rejects(writeFuseFile(fs, "/prefix", source()), error => error === failure);
    assert.deepEqual(await readFuseFile(core, "/prefix"), Uint8Array.of(8, 9));
  } finally { await core.destroy(); }
});
