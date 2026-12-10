import { linkFusePath, mkdirFusePath, readFuseDirectory, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createZipCommand } from "./index.js";

test("ZIP stdout uses streaming storage when its cwd cannot create anonymous files", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Uint8Array.of(1, 2, 3));
  const core = memory;
  let scratch = 0, output = 0;
  const fs: FuseFileSystem = { ...core,
    async getattr(...args) { return { ...await core.getattr(...args), anonymousFiles: false }; },
    async lookup(...args) { const entry = await core.lookup(...args); return { ...entry, attr: { ...entry.attr, anonymousFiles: false } }; },
    async createAnonymous() { scratch++; throw new Error("scratch is unavailable in this directory"); },
  };
  let stderr = "";
  const result = await createZipCommand().execute({ command: "zip", args: ["-q", "-", "input"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write(bytes) { output += bytes.length; } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(scratch, 0);
  assert.ok(output > 3);
});

test("ZIP releases per-member inode references during recursive archiving", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/input");
  for (let index = 0; index < 300; index++) await writeFuseFile(memory, `/input/file-${index}`, Uint8Array.of(1));
  const core = memory;
  let live = 0, peak = 0;
  const acquire = () => { peak = Math.max(peak, ++live); };
  const fs: FuseFileSystem = { ...core,
    async lookup(...args) { const result = await core.lookup(...args); acquire(); return result; },
    async createAnonymous(...args) { const result = await core.createAnonymous!(...args); acquire(); return result; },
    async publish(...args) { const result = await core.publish!(...args); acquire(); return result; },
    async forget(ino, count) { await core.forget(ino, count); live -= count; },
  };
  let stderr = "";
  const result = await createZipCommand().execute({ command: "zip", args: ["-qr", "/archive.zip", "input"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(live, 0);
  assert.ok(peak < 64, `retained inode reference high-water: ${peak}`);
});

for (const size of [131071, 2097153]) test(`hardlinked ZIP update streams ${size} bytes with bounded outstanding I/O`, async () => {
  // MemoryFileSystem supplies test backing storage; these counters measure
  // command I/O admission, not external-spool or process-RSS qualification.
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", new Uint8Array(size).fill(17));
  await writeFuseFile(fs, "/second", new Uint8Array(size).fill(23));
  let current = 0, peak = 0, maximumRead = 0, activeWrites = 0, peakWrites = 0, publications = 0;
  let stagedBytes = 0, peakStagedBytes = 0;
  const core = fs;
  const staged = new Map<Awaited<ReturnType<NonNullable<FuseFileSystem["createAnonymous"]>>>["ino"], number>();
  const view: FuseFileSystem = { ...core,
    async createAnonymous(...args) { const file = await core.createAnonymous!(...args); staged.set(file.ino, 0); return file; },
    async read(...args) { maximumRead = Math.max(maximumRead, args[3]); return core.read(...args); },
    async write(...args) {
      const bytes = args[3];
      activeWrites++; current += bytes.length;
      peakWrites = Math.max(peakWrites, activeWrites); peak = Math.max(peak, current);
      try {
        await Promise.resolve();
        const count = await core.write!(...args);
        if (staged.has(args[0])) { staged.set(args[0], staged.get(args[0])! + count); stagedBytes += count; peakStagedBytes = Math.max(peakStagedBytes, stagedBytes); }
        return count;
      } finally { activeWrites--; current -= bytes.length; }
    },
    async release(...args) { await core.release(...args); if (staged.has(args[0])) { stagedBytes -= staged.get(args[0])!; staged.delete(args[0]); } },
    async publish(...args) { if (args[3].preserveIdentity) publications++; return core.publish!(...args); },
  };
  const command = createZipCommand({ limits: { chunkSize: 4096, maxBufferedFileBytes: 1024, maxInputMemoryBytes: 1024 } });
  for (const file of ["first", "second"]) {
    let stderr = "";
    const result = await command.execute({ command: "zip", args: ["-q", "-0", "/archive.zip", file], cwd: "/", env: {}, fs: view,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    if (file === "first") await linkFusePath(fs, "/archive.zip", "/alias.zip");
  }
  assert.equal(publications, 1);
  assert.equal((await statFusePath(fs, "/archive.zip")).ino, (await statFusePath(fs, "/alias.zip")).ino);
  assert.equal((await statFusePath(fs, "/archive.zip")).nlink, 2n);
  assert.equal(peakWrites, 1);
  assert.ok(peak > 0 && peak <= 4096, `outstanding write bytes: ${peak}`);
  assert.ok(maximumRead > 0 && maximumRead <= 4096, `range read size: ${maximumRead}`);
  assert.equal(current, 0);
  assert.equal(stagedBytes, 0);
  // Backing bytes intentionally scale with the payload and are NOT part of the
  // bounded transfer assertion. A memory-backed run cannot qualify Worker RAM.
  assert.ok(peakStagedBytes >= size, `provider staged storage: ${peakStagedBytes}`);
  assert.ok(peakStagedBytes > peak * 32);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["alias.zip", "archive.zip", "first", "second"]);
});
