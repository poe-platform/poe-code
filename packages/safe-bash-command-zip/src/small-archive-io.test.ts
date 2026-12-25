import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipArchive } from "safe-bash-zip-engine/zip-format";
import { createZipCommand } from "./index.js";

test("quiet ZIP creation avoids display-only metadata reads and preserves archive bytes", async t => {
  const memory = createMemoryFuseFileSystem();
  const files = new Map(Array.from({ length: 1000 }, (_, index) => [
    `f${String(index).padStart(4, "0")}`,
    Uint8Array.from({ length: 512 }, (_, offset) => (offset + index * 17) % 251),
  ]));
  const signal = new AbortController().signal;
  const limits = settings({});
  let reads = 0;
  const fs: FuseFileSystem = { ...memory,
    async read(...args) { reads++; return memory.read(...args); },
  };
  try {
    for (const [name, bytes] of files) {
      await writeFuseFile(memory, `/${name}`, bytes);
    }
    let quietArchiveHash: string | undefined;
    for (const quiet of [true, false]) {
      for (const name of files.keys()) await setattrFusePath(memory, `/${name}`, { mtimeNs: 1577836800000000000n, atimeNs: 1577836800000000000n });
      let stdout = "", stderr = "";
      reads = 0;
      const path = quiet ? "/quiet.zip" : "/progress.zip";
      const result = await createZipCommand().execute({ command: "zip",
        args: [...(quiet ? ["-q"] : []), "-0", path, ...files.keys()], cwd: "/", env: {}, fs, signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stdout + stderr);
      assert.equal(stderr, "");
      if (quiet) {
        assert.equal(stdout, "");
        t.diagnostic(`quiet backing reads: ${reads}`);
        // The unused progress-count scan raised this fixture to 207,773 reads.
        assert.ok(reads <= 190000, `display-only counting must not read metadata: ${reads}`);
      } else assert.equal(stdout, [...files.keys()].map(name => `  adding: ${name} (stored 0%)\n`).join(""));
      const bytes = await readFuseFile(memory, path);
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (quiet) quietArchiveHash = hash;
      else assert.equal(hash, quietArchiveHash);
      const archive = await readZipArchive(bytes, limits, signal);
      assert.deepEqual(archive.entries.map(entry => entry.name), [...files.keys()]);
      for (const entry of archive.entries) {
        assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }), files.get(entry.name));
      }
    }
  } finally { await memory.destroy(); }
});

for (const store of [false, true]) for (const spill of [false, true]) test(`ZIP bounds scratch I/O (store=${store}, incompressible spill=${spill})`, async t => {
  const memory = createMemoryFuseFileSystem();
  const files = new Map(Array.from({ length: 13 }, (_, index) => [
    `document-${String(index).padStart(2, "0")}.txt`,
    new TextEncoder().encode(`DOCUMENT ${index} CONTENT\n`.repeat(64)),
  ]));
  if (spill) {
    let state = 123456789;
    for (const bytes of files.values()) for (let index = 0; index < bytes.length; index++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      bytes[index] = state & 255;
    }
  }
  for (const [name, bytes] of files) await writeFuseFile(memory, `/${name}`, bytes);
  const counts = { anonymous: 0, reads: 0, writes: 0, stats: 0, publications: 0, live: 0 };
  let largestRead = 0, largestWrite = 0;
  const fs: FuseFileSystem = { ...memory,
    async createAnonymous(...args) { counts.anonymous++; counts.live++; return memory.createAnonymous!(...args); },
    async lookup(...args) { const entry = await memory.lookup(...args); counts.live++; return entry; },
    async publish(...args) { const entry = await memory.publish!(...args); counts.publications++; counts.live++; return entry; },
    async forget(ino, count) { await memory.forget(ino, count); counts.live -= count; },
    async read(...args) { counts.reads++; largestRead = Math.max(largestRead, args[3]); return memory.read(...args); },
    async write(...args) { counts.writes++; largestWrite = Math.max(largestWrite, args[3].length); return memory.write!(...args); },
    async getattr(...args) { counts.stats++; return memory.getattr(...args); },
  };
  const signal = new AbortController().signal;
  const limits = settings({ limits: spill
    ? { chunkSize: 512, maxBufferedFileBytes: 128, maxInputMemoryBytes: 512 }
    : { maxBufferedFileBytes: 65536, maxInputMemoryBytes: 65536 } });
  let diagnostic = "";
  try {
    const result = await createZipCommand({ limits }).execute({ command: "zip",
      args: ["-q", ...(store ? ["-0"] : []), "bundle.zip", ...files.keys()], cwd: "/", env: {}, fs, signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, diagnostic);
    t.diagnostic(JSON.stringify(counts));
    assert.equal(counts.publications, 1);
    assert.equal(counts.live, 0);
    const archive = await readZipArchive(await readFuseFile(memory, "/bundle.zip"), settings({}), signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), [...files.keys()]);
    for (const entry of archive.entries) {
      assert.equal(entry.method, store || spill ? 0 : 8);
      // Decoding also checks each member's CRC.
      assert.deepEqual(await collectBytes(decodeZipEntry(entry, settings({}), signal), { signal }), files.get(entry.name));
    }
    if (spill) {
      assert.ok(counts.anonymous > 2, "incompressible input must spill under a small budget");
      assert.ok(largestRead <= limits.chunkSize, `read size: ${largestRead}`);
      assert.ok(largestWrite <= limits.chunkSize, `write size: ${largestWrite}`);
    } else {
      assert.ok(counts.anonymous <= 2, `anonymous files: ${counts.anonymous}`);
      assert.ok(counts.reads <= 64, `backing reads: ${counts.reads}`);
      assert.ok(counts.writes <= 64, `backing writes: ${counts.writes}`);
      assert.ok(counts.stats <= 160, `backing getattr: ${counts.stats}`);
    }
  } finally { await memory.destroy(); }
});
