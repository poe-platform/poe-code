import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipIndexedArchive } from "./zip-format.js";
import { openZipSource, ZipScope } from "./zip/safety.js";
import { createZipScratchFactory } from "./zip/scratch.js";
import expected from "./fixtures/pivot-entries.json" with { type: "json" };

// Apache POI's 19,460-byte, 27-member ExcelPivotTableSample.xlsx (Apache-2.0).
// https://github.com/apache/poi/blob/trunk/test-data/spreadsheet/ExcelPivotTableSample.xlsx
// See fixtures/poi-LICENSE. Expected names and SHA-256s were read with Python zipfile.
test("small XLSX listing reuses metadata windows and preserves every extracted member", async t => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input.xlsx", await readFile(new URL("./fixtures/ExcelPivotTableSample.xlsx", import.meta.url)));
  let reads = 0, stats = 0, tailReads = 0;
  const fs: FuseFileSystem = new Proxy(memory, { get(target, key, receiver) {
    if (key === "getattr") return (...args: Parameters<FuseFileSystem["getattr"]>) => { stats++; return target.getattr(...args); };
    if (key === "read") return (...args: Parameters<FuseFileSystem["read"]>) => {
      reads++;
      if (args[2] === 16384n && args[3] === 3076) tailReads++;
      return target.read(...args);
    };
    return Reflect.get(target, key, receiver);
  } });
  const signal = new AbortController().signal;
  const limits = settings({});
  const scope = new ZipScope({ fs, command: "unzip", args: [], env: {}, cwd: "/", signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } }, limits);
  const scratch = createZipScratchFactory(scope, "/");
  try {
    const input = await openZipSource(scope, "/input.xlsx");
    try {
      const archive = await readZipIndexedArchive(input.source, limits, signal, scratch);
      try {
        const names = [];
        for await (const entry of archive.entries) names.push(entry.name);
        assert.deepEqual(names, expected.map(([name]) => name));
        t.diagnostic(JSON.stringify({ reads, stats, tailReads }));
        assert.ok(tailReads <= 3, `repeated tail-window reads: ${tailReads}`);
        assert.ok(reads < 75, `filesystem reads: ${reads}`);
        assert.ok(stats < 155, `filesystem getattr calls: ${stats}`);
        for (let index = 0; index < expected.length; index++) {
          const entry = await archive.entries.get(index);
          const bytes = await collectBytes(decodeZipEntry(entry, limits, signal), { signal });
          assert.equal(createHash("sha256").update(bytes).digest("hex"), expected[index]![1], entry.name);
        }
        await writeFuseFile(memory, "/input.xlsx", new Uint8Array(input.source.size));
        for (const index of [expected.length - 1, 0]) await assert.rejects(archive.entries.get(index), /archive changed/);
      } finally { await archive.close(); }
    } finally { await input.close(); }
  } finally { await scratch.close(); await scope.close(); await memory.destroy(); }
});
