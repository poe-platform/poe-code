import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { MemoryFileSystem } from "../../safe-fs/src/fs/memory/index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixtures = readFileSync(new URL("./fixtures/fuse-retained.tsv", import.meta.url), "utf8").trimEnd().split("\n");
for (const [index, fixture] of fixtures.entries()) {
  test(`shared retained inode fixture ${index}`, async () => {
    const [initial, appended, replacement, retained, position] = fixture.split("\t") as [string, string, string, string, string];
    const storage = new MemoryFileSystem();
    await storage.writeFile("/file", encode(initial));
    const fs = storage.fuse!;
    try {
      const entry = await fs.lookup(fs.root, encode("file"));
      const fh = await fs.open(entry.ino, { access: "readwrite" });
      await storage.rename("/file", "/moved");
      await storage.unlink("/moved");
      await storage.writeFile("/file", encode(replacement));
      await fs.forget(entry.ino, 1);
      assert.deepEqual(await fs.append!(entry.ino, fh, encode(appended)), { count: encode(appended).length, position: BigInt(position) });
      assert.equal(new TextDecoder().decode(await fs.read(entry.ino, fh, 0n, 100)), retained);
      assert.equal(new TextDecoder().decode(await storage.readFile("/file")), replacement);
      await fs.release(entry.ino, fh);
      await assert.rejects(fs.getattr(entry.ino), { code: "EBADF" });
    } finally { await fs.destroy(); }
  });
}

for (const value of readFileSync(new URL("./fixtures/fuse-payload-sizes.txt", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared retained payload size ${value}`, async () => {
    const size = Number(value), payload = new Uint8Array(size).fill(97);
    const storage = new MemoryFileSystem();
    await storage.writeFile("/file", new Uint8Array());
    const fs = storage.fuse!;
    try {
      const entry = await fs.lookup(fs.root, encode("file"));
      const fh = await fs.open(entry.ino, { access: "readwrite" });
      assert.deepEqual(await fs.append!(entry.ino, fh, payload), { count: size, position: BigInt(size) });
      assert.deepEqual(await fs.read(entry.ino, fh, 0n, size), payload);
      assert.deepEqual(await fs.append!(entry.ino, fh, encode("!")), { count: 1, position: BigInt(size + 1) });
      await fs.release(entry.ino, fh);
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); }
  });
}

test("lookup checks parent type before name", async () => {
  const storage = new MemoryFileSystem();
  await storage.writeFile("/file", encode("abc"));
  const fs = storage.fuse!;
  try {
    const entry = await fs.lookup(fs.root, encode("file"));
    await assert.rejects(fs.lookup(entry.ino, encode("..")), { code: "ENOTDIR" });
  } finally { await fs.destroy(); }
});
