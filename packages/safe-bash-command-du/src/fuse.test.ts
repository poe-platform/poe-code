import { mkdirFusePath, writeFuseFile, linkFusePath } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { run } from "./test-helpers.js";

test("du counts exact native sizes beyond Number precision and deduplicates aliases", async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/tree");
  await writeFuseFile(memory, "/tree/file", new Uint8Array());
  await linkFusePath(memory, "/tree/file", "/tree/alias");
  const core = memory;
  const fs = { ...core, async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    return entry.attr.type === "file" ? { ...entry, attr: { ...entry.attr, size: 9007199254740993n } } : entry;
  } };
  try {
    const result = await run(["-bc", "tree", "tree"], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "9007199254740993\ttree\n9007199254740993\ttotal\n");
  } finally { await core.destroy(); }
});

test("du batches child metadata through statChildren", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/d/sub", { recursive: true });
  for (let i = 0; i < 1200; i++) await writeFuseFile(backing, `/d/f${i}`, new Uint8Array(1));
  await writeFuseFile(backing, "/d/sub/inner", new Uint8Array(1));
  const expected = await run(["-ab", "/d"], {}, { fs: backing });
  const batches: number[] = [];
  let lookups = 0;
  const batching: FuseFileSystem = { ...backing,
    async lookup(...args: Parameters<FuseFileSystem["lookup"]>) {
      if (new TextDecoder().decode(args[1]).startsWith("f")) lookups++;
      return backing.lookup(...args);
    },
    async statChildren(parent, names) {
      batches.push(names.length);
      return Promise.all(names.map(async name => {
        const entry = await backing.lookup(parent, name);
        await backing.forget(entry.ino, 1);
        return entry.attr;
      }));
    } };
  const result = await run(["-ab", "/d"], {}, { fs: batching });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected.stdout);
  assert.deepEqual(batches, [1000, 201, 1]);
  assert.equal(lookups, 0);
});
