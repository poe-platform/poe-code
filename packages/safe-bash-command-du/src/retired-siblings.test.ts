import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseDirectoryEntry, type FuseStat } from "@poe-code/safe-fs/core";
import { linkFusePath, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run, wrapped } from "./test-helpers.js";

for (const flags of ["-abc", "-ablc", "-abSc", "--inodes"]) {
  test(`du preserves frozen provider records and nonmonotonic siblings with ${flags}`, async () => {
    const base = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(base, "/tree/middle/deep", { recursive: true });
      for (const [path, size] of [["a", 2], ["z", 5], ["middle/first", 7], ["middle/deep/end", 11]] as const) {
        await writeFuseFile(base, `/tree/${path}`, new Uint8Array(size));
      }
      await linkFusePath(base, "/tree/a", "/tree/middle/alias");
      const args = [flags, "/tree", "/tree/middle", "/tree/a"];
      const expected = await run(args, {}, { fs: base });
      const supplied: (readonly FuseDirectoryEntry[])[] = [];
      const pages: (readonly FuseStat[])[] = [];
      const snapshots: unknown[] = [];
      const fs = wrapped(base, {
        async readdir(...arguments_) {
          const page = await base.readdir(...arguments_);
          assert.equal(page.eof, true);
          const entries = page.entries.toReversed().map((entry, index) => Object.freeze({ ...entry, nextOffset: BigInt(index + 1) }));
          supplied.push(Object.freeze(entries));
          snapshots.push(entries.map(entry => ({ ...entry, name: new Uint8Array(entry.name) })));
          return Object.freeze({ entries: Object.freeze(entries), eof: true });
        },
        async statChildren(parent, names) {
          const stats = await Promise.all(names.map(async name => {
            const entry = await base.lookup(parent, name);
            await base.forget(entry.ino, 1);
            return Object.freeze({ ...entry.attr });
          }));
          pages.push(Object.freeze(stats));
          return Object.freeze(stats);
        },
      });
      assert.deepEqual(await run(args, {}, { fs }), expected);
      assert.deepEqual(supplied, snapshots);
      assert.ok(pages.length >= 3);
      assert.ok(pages.every(page => page.length > 0 && page.every(stat => Object.isFrozen(stat))));
    } finally { await base.destroy(); }
  });
}

test("du observes every sibling before output and retains future metadata across descent", async () => {
  const base = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(base, "/tree/middle", { recursive: true });
    await writeFuseFile(base, "/tree/a", new Uint8Array(2));
    await writeFuseFile(base, "/tree/middle/file", new Uint8Array(3));
    await writeFuseFile(base, "/tree/z", new Uint8Array(5));
    const events: string[] = [];
    const decoder = new TextDecoder();
    const fs = wrapped(base, {
      async statChildren(parent, names) {
        events.push(`stat:${names.map(name => decoder.decode(name)).join(",")}`);
        return Object.freeze(await Promise.all(names.map(async name => {
          const entry = await base.lookup(parent, name);
          await base.forget(entry.ino, 1);
          return Object.freeze({ ...entry.attr });
        })));
      },
    });
    let changed = false;
    const result = await run(["-ab", "/tree"], {}, { fs, stdout: { async write(bytes) {
      events.push(`out:${decoder.decode(bytes).trimEnd()}`);
      if (!changed) {
        changed = true;
        await writeFuseFile(base, "/tree/z", new Uint8Array(100));
      }
    } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(events, ["stat:a,middle,z", "out:2\t/tree/a", "stat:file",
      "out:3\t/tree/middle/file", "out:3\t/tree/middle", "out:5\t/tree/z", "out:10\t/tree"]);
  } finally { await base.destroy(); }
});
