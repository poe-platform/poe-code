import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../../safe-fs/src/fs/devices/fuse.js";
import { readFuseFile, readFuseFileStream, openFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const row of readFileSync(new URL("./fixtures/fuse-io.tsv", import.meta.url), "utf8").trim().split("\n")) test(`shared runtime IO: ${row}`, async () => {
  const [kind, operation, start, end, cap, outcome, hex] = row.split("\t");
  const memory = new MemoryFileSystem(), fs = createDeviceFuseFileSystem(memory.fuse!);
  await memory.writeFile("/file", bytes("abcdef")); await memory.mkdir("/directory");
  try {
    const path = kind === "null" || kind === "zero" ? `/dev/${kind}` : `/${kind}`;
    const options = { start: Number(start), ...(end === "-" ? {} : { endExclusive: Number(end) }), ...(cap === "-" ? {} : { maxBytes: Number(cap) }), chunkSize: 2 };
    const reading = operation === "collect" ? readFuseFile(fs, path, options) : (async () => {
      const chunks: Uint8Array[] = []; for await (const chunk of readFuseFileStream(fs, path, options)) chunks.push(chunk); return Buffer.concat(chunks);
    })();
    if (outcome === "OK") assert.equal(Buffer.from(await reading).toString("hex"), hex === "-" ? "" : hex);
    else await assert.rejects(reading, { code: outcome });
  } finally { await fs.destroy(); await memory.fuse!.destroy(); }
});

test("runtime streaming preserves the opened inode after replacement", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await memory.writeFile("/file", bytes("original"));
  try {
    const stream = readFuseFileStream(fs, "/file", { chunkSize: 3 });
    assert.deepEqual((await stream.next()).value, bytes("ori"));
    await memory.rm("/file"); await memory.writeFile("/file", bytes("replacement"));
    assert.deepEqual((await stream.next()).value, bytes("gin"));
    assert.deepEqual((await stream.next()).value, bytes("al"));
    assert.equal((await stream.next()).done, true);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("replacement"));
  } finally { await fs.destroy(); await memory.fuse!.destroy(); }
});

test("explicit retained open keeps authority through a rename", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await memory.writeFile("/file", bytes("old"));
  try {
    const opened = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
    await memory.rename("/file", "/moved"); await memory.writeFile("/file", bytes("replacement"));
    await fs.write(opened.ino, opened.fh, 0n, bytes("new"));
    assert.deepEqual(await memory.readFile("/moved"), bytes("new"));
    await opened.release(); await opened.release();
    await assert.rejects(fs.getattr(opened.ino), { code: "EBADF" });
  } finally { await fs.destroy(); await memory.fuse!.destroy(); }
});

test("sequential handles retain finite bound and non-seeking rules", async () => {
  const memory = new MemoryFileSystem(), raw = memory.fuse!;
  await memory.writeFile("/file", bytes("abcdef"));
  const fs = { ...raw, async fileInfo() { return { seekable: false, appendPosition: false }; } };
  try {
    await assert.rejects(readFuseFile(fs, "/file"), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 6 }), bytes("abcdef"));
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 5 }), { code: "EFBIG" });
    await assert.rejects(readFuseFileStream(fs, "/file", { start: 1 }).next(), { code: "ESPIPE" });
  } finally { await raw.destroy(); }
});

test("runtime open admits retained character metadata", async () => {
  const memory = new MemoryFileSystem(), fs = createDeviceFuseFileSystem(memory.fuse!);
  try {
    const opened = await openFuseFile(fs, "/dev/zero", { flag: "r" });
    assert.deepEqual(await fs.read(opened.ino, opened.fh, 0n, 3), Uint8Array.of(0, 0, 0));
    await opened.release();
  } finally { await fs.destroy(); await memory.fuse!.destroy(); }
});
