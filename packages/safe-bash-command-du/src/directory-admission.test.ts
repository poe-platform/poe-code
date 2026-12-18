import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { run, wrapped } from "./test-helpers.js";

for (const [label, length, admitted] of [["path/name", 16, 0], ["metadata", 4, 4]] as const) {
  for (const pageSize of [1, 8]) {
    for (const scanning of [false, true]) {
      test(`${label} admission stops directory enumeration before retaining later names (page ${pageSize}, scan ${scanning})`, async t => {
        const base = createMemoryFuseFileSystem();
        await mkdirFusePath(base, "/d");
        const names = Array.from({ length: 8 }, (_, index) => new TextEncoder().encode(String(index).repeat(length)));
        const visited: number[] = [];
        let opened = 0, released = 0, batches = 0, scans = 0;
        const decoded: number[] = [];
        const fromCharCode = String.fromCharCode;
        t.mock.method(String, "fromCharCode", (...codes: number[]) => {
          decoded.push(...codes);
          return fromCharCode(...codes);
        });
        const fs = wrapped(base, {
          async opendir(...args) { opened++; return base.opendir(...args); },
          async releasedir(...args) { released++; return base.releasedir(...args); },
          async readdir(_ino, _handle, offset) {
            const start = Number(offset);
            return { entries: names.slice(start, start + pageSize).map((name, index) => ({
              get name() { visited.push(start + index); return name; },
              type: "file" as const, nextOffset: BigInt(start + index + 1),
            })), eof: start + pageSize >= names.length };
          },
          async statChildren() { batches++; return []; },
          ...(scanning ? { async scanTree() { scans++; return []; } } : {}),
        });
        try {
          const result = await run(["-bc", "d"], { limits: {
            maxEntries: 20, maxDirectoryEntries: 20, maxPathBytes: 10, maxMetadataBytes: 25,
          } }, { fs });
          assert.equal(result.exitCode, 1);
          assert.equal(result.stdout, "");
          assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
          // SafeFS owns the supplied page; du must not request another page after rejection.
          assert.deepEqual([...new Set(visited)], Array.from({ length: pageSize === 8 ? 8 : admitted + 1 }, (_, index) => index));
          assert.deepEqual(decoded, names.slice(0, admitted).flatMap(name => [...name]));
          assert.equal(batches, 0);
          assert.equal(scans, 0);
          assert.equal(opened, 1);
          assert.equal(released, opened);
        } finally { await base.destroy(); }
      });
    }
  }
}
