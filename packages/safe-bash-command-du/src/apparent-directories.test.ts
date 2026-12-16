import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { metadata, run, seed } from "./test-helpers.js";

test("apparent totals include provider directory sizes while allocation and inode counts remain independent", async () => {
  const base = createMemoryFuseFileSystem();
  await seed(base);
  const fs = metadata(base, (stat, path) => ({
    ...stat,
    size: stat.type === "directory" ? path === "/tree" ? 4096n : 2048n : stat.size,
    allocatedBytes: 512n,
  }));
  try {
    // st_size: tree=4096, sub=2048, a=3, b=5; apparent totals include each entry.
    for (const [args, stdout] of [
      [["-bc", "tree"], "2053\ttree/sub\n6152\ttree\n6152\ttotal\n"],
      [["--apparent-size", "-B1", "-s", "tree"], "6152\ttree\n"],
      [["-bS", "tree"], "2053\ttree/sub\n4099\ttree\n"],
      [["-B1", "tree"], "1024\ttree/sub\n2048\ttree\n"],
      [["--inodes", "-b", "tree"], "2\ttree/sub\n4\ttree\n"],
    ] as const) {
      assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" }, args.join(" "));
    }
    assert.deepEqual(await run(["-bc", "tree"], {}, { fs: base }), {
      exitCode: 0, stdout: "5\ttree/sub\n8\ttree\n8\ttotal\n", stderr: "",
    });
  } finally { await base.destroy(); }
});

test("invalid directory apparent size suppresses its total", async () => {
  const base = createMemoryFuseFileSystem();
  const fs = metadata(base, stat => ({ ...stat, size: -1n }));
  try {
    const result = await run(["-bc", "/"], {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("apparent size invalid; total suppressed"), result.stderr);
  } finally { await base.destroy(); }
});

test("synchronous apparent totals include directory sizes without mutating the provider", () => {
  const nodes: Readonly<Record<string, SyncDuVfsNode>> = {
    "/tree": { type: "directory", size: 4096, children: [{ name: "sub", type: "directory", size: 2048 }] },
    "/tree/sub": { type: "directory", size: 2048, children: [{ name: "file", type: "file", size: 8 }] },
    "/tree/sub/file": { type: "file", size: 8 },
  };
  const before = structuredClone(nodes);
  for (const [args, expected] of [
    [["-bc", "tree"], "2056\ttree/sub\n6152\ttree\n6152\ttotal\n"],
    [["--apparent-size", "-B1", "-s", "tree"], "6152\ttree\n"],
    [["-bS", "tree"], "2056\ttree/sub\n4096\ttree\n"],
    [["--inodes", "-b", "tree"], "2\ttree/sub\n3\ttree\n"],
  ] as const) {
    assert.equal(evalSyncDu(args, "/", {}, path => nodes[path]), expected, args.join(" "));
  }
  assert.deepEqual(nodes, before);
});
