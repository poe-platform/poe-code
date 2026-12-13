import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../../safe-fs/src/fs/devices/fuse.js";
import { readFuseFile, readFuseFileStream, openFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);

test("acquired transfer hints bound default reads without overriding stream controls", async () => {
  const raw = createMemoryFuseFileSystem();
  const input = new Uint8Array(4 * 1024 * 1024 + 1).fill(7);
  await writeFuseFile(raw, "/file", input);
  try {
    for (const [hint, seekable, type, expected] of [
      [undefined, true, "file", 65536], [4096n, true, "file", 65536], [0n, true, "file", 65536],
      [4194304n, true, "file", 4194304], [2n ** 64n - 1n, true, "file", 8388608],
      [4194304n, false, "file", 65536], [4194304n, true, "character", 65536],
    ] as const) {
      for (const collecting of [false, true]) {
        const reads: number[] = [];
        let releases = 0, forgets = 0;
        const fs = { ...raw,
          async readAll() { throw new FsError("ENOTSUP"); },
          async readChild() { throw new FsError("ENOTSUP"); },
          async openReadRange() { throw new FsError("ENOTSUP"); },
          async openSnapshot() { throw new FsError("ENOTSUP"); },
          async getattr(...args: Parameters<typeof raw.getattr>) {
            const stat = await raw.getattr(...args);
            if (args[1] === undefined) return stat;
            delete stat.preferredIoBlockSize;
            return { ...stat, type, ...(hint === undefined ? {} : { preferredIoBlockSize: hint }) };
          },
          async fileInfo() { return { seekable, appendPosition: false, wholeFile: true }; },
          async read(...args: Parameters<typeof raw.read>) { reads.push(args[3]); return raw.read(...args); },
          async release(...args: Parameters<typeof raw.release>) { releases++; return raw.release(...args); },
          async forget(...args: Parameters<typeof raw.forget>) { forgets++; return raw.forget(...args); },
        };
        const options = { maxBytes: 16 * 1024 * 1024 };
        const output = collecting ? await readFuseFile(fs, "/file", options)
          : Buffer.concat(await Array.fromAsync(readFuseFileStream(fs, "/file", options)));
        assert.deepEqual(new Uint8Array(output), input);
        assert.equal(reads[0], expected);
        assert.equal(reads.length, Math.ceil(input.length / expected) + 1);
        assert.equal(releases, 1);
        assert.equal(forgets, 1);
      }
    }
  } finally { await raw.destroy(); }
});
for (const row of readFileSync(new URL("./fixtures/fuse-io.tsv", import.meta.url), "utf8").trim().split("\n")) test(`shared runtime IO: ${row}`, async () => {
  const [kind, operation, start, end, cap, outcome, hex] = row.split("\t");
  const raw = createMemoryFuseFileSystem(), fs = createDeviceFuseFileSystem(raw);
  await writeFuseFile(fs, "/file", bytes("abcdef")); await fs.mkdir!(fs.root, bytes("directory"), 0o755);
  try {
    const path = kind === "null" || kind === "zero" ? `/dev/${kind}` : `/${kind}`;
    const options = { start: Number(start), ...(end === "-" ? {} : { endExclusive: Number(end) }), ...(cap === "-" ? {} : { maxBytes: Number(cap) }), chunkSize: 2 };
    const reading = operation === "collect" ? readFuseFile(fs, path, options) : (async () => {
      const chunks: Uint8Array[] = []; for await (const chunk of readFuseFileStream(fs, path, options)) chunks.push(chunk); return Buffer.concat(chunks);
    })();
    if (outcome === "OK") assert.equal(Buffer.from(await reading).toString("hex"), hex === "-" ? "" : hex);
    else await assert.rejects(reading, { code: outcome });
  } finally { await fs.destroy(); await raw.destroy(); }
});

test("runtime streaming preserves the opened inode after replacement", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("original"));
  try {
    const stream = readFuseFileStream(fs, "/file", { chunkSize: 3 });
    assert.deepEqual((await stream.next()).value, bytes("ori"));
    await fs.unlink!(fs.root, bytes("file")); await writeFuseFile(fs, "/file", bytes("replacement"));
    assert.deepEqual((await stream.next()).value, bytes("gin"));
    assert.deepEqual((await stream.next()).value, bytes("al"));
    assert.equal((await stream.next()).done, true);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("replacement"));
  } finally { await fs.destroy(); }
});

test("explicit retained open keeps authority through a rename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("old"));
  try {
    const opened = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
    await fs.rename!(fs.root, bytes("file"), fs.root, bytes("moved")); await writeFuseFile(fs, "/file", bytes("replacement"));
    await fs.write(opened.ino, opened.fh, 0n, bytes("new"));
    assert.deepEqual(await readFuseFile(fs, "/moved"), bytes("new"));
    await opened.release(); await opened.release();
    await assert.rejects(fs.getattr(opened.ino), { code: "EBADF" });
  } finally { await fs.destroy(); }
});

test("sequential handles retain finite bound and non-seeking rules", async () => {
  const raw = createMemoryFuseFileSystem();
  await writeFuseFile(raw, "/file", bytes("abcdef"));
  const fs = { ...raw, async fileInfo() { return { seekable: false, appendPosition: false }; } };
  try {
    await assert.rejects(readFuseFile(fs, "/file"), { code: "EFBIG" });
    assert.deepEqual(await readFuseFile(fs, "/file", { maxBytes: 6 }), bytes("abcdef"));
    await assert.rejects(readFuseFile(fs, "/file", { maxBytes: 5 }), { code: "EFBIG" });
    await assert.rejects(readFuseFileStream(fs, "/file", { start: 1 }).next(), { code: "ESPIPE" });
  } finally { await raw.destroy(); }
});

test("runtime open admits retained character metadata", async () => {
  const raw = createMemoryFuseFileSystem(), fs = createDeviceFuseFileSystem(raw);
  try {
    const opened = await openFuseFile(fs, "/dev/zero", { flag: "r" });
    assert.deepEqual(await fs.read(opened.ino, opened.fh, 0n, 3), Uint8Array.of(0, 0, 0));
    await opened.release();
  } finally { await fs.destroy(); await raw.destroy(); }
});
