import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { blockSize, formatSize } from "./format.js";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { run, seed } from "./test-helpers.js";

// GNU du rounds human-readable inode counts upward in the selected base.
for (const [count, binary, decimal] of [
  [999n, "999", "999"],
  [1000n, "1000", "1.0k"],
  [1023n, "1023", "1.1k"],
  [1024n, "1.0K", "1.1k"],
  [9007199254740993n, "8.1P", "9.1P"],
] as const) {
  test(`human-readable inode count ${count}`, () => {
    assert.equal(formatSize(count, blockSize("human-readable")), binary);
    assert.equal(formatSize(count, blockSize("si")), decimal);
  });
}

test("inode reports and totals retain human formatting in async and sync execution", async () => {
  const fs = createMemoryFuseFileSystem();
  const children = Array.from({ length: 1023 }, (_, index) => ({ name: String(index), type: "file" as const, size: 0 }));
  const root: SyncDuVfsNode = { type: "directory", size: 0, children };
  const file: SyncDuVfsNode = { type: "file", size: 0 };
  try {
    await mkdirFusePath(fs, "/tree");
    for (const child of children) await writeFuseFile(fs, `/tree/${child.name}`, new Uint8Array());
    for (const [flag, amount] of [["-h", "1.0K"], ["--si", "1.1k"]] as const) {
      const args = ["--inodes", flag, "-sc", "tree"];
      const stdout = `${amount}\ttree\n${amount}\ttotal\n`;
      assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });
      assert.equal(evalSyncDu(args, "/", {}, path => path === "/tree" ? root : file), stdout);
    }
    const limited = await run(["--inodes", "-h", "tree"], { limits: { maxOutputBytes: 9 } }, { fs });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
  } finally { await fs.destroy(); }
});

test("fixed block units never scale inode reports or totals", async () => {
  const fs = createMemoryFuseFileSystem();
  const nodes: Readonly<Record<string, SyncDuVfsNode>> = {
    "/tree": { type: "directory", size: 0, children: [
      { name: "a", type: "file", size: 3 }, { name: "sub", type: "directory", size: 0 },
    ] },
    "/tree/a": { type: "file", size: 3 },
    "/tree/sub": { type: "directory", size: 0, children: [{ name: "b", type: "file", size: 5 }] },
    "/tree/sub/b": { type: "file", size: 5 },
  };
  try {
    await seed(fs);
    for (const flags of [[], ["-k"], ["-m"], ["-B2"], ["-BK"], ["-h", "-k"], ["--si", "-m"]]) {
      const args = ["--inodes", ...flags, "-sc", "tree"];
      const stdout = "4\ttree\n4\ttotal\n";
      assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });
      assert.equal(evalSyncDu(args, "/", {}, path => nodes[path]), stdout);
    }
  } finally { await fs.destroy(); }
});
