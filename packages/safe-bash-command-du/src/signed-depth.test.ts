import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu, type SyncDuVfsNode } from "./index.js";
import { run, trace } from "./test-helpers.js";

// GNU coreutils 9.7/9.10 recordings: negative depths still report operand roots.
const cases = [
  ["0", "4\ttree\n"], ["1", "2\ttree/sub\n4\ttree\n"],
  ["+1", "2\ttree/sub\n4\ttree\n"], ["-1", "4\ttree\n"], ["-2", "4\ttree\n"],
] as const;

test("signed reporting depths match recorded GNU output and preserve the tree", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/tree/sub", { recursive: true, mode: 0o755 });
    await writeFuseFile(fs, "/tree/sub/a", new TextEncoder().encode("a"), { mode: 0o644 });
    await symlinkFusePath(fs, "sub", "/tree/zlink");
    const paths = ["/tree", "/tree/sub", "/tree/sub/a", "/tree/zlink"];
    const before = await Promise.all(paths.map(path => statFusePath(fs, path, { followFinal: false })));
    for (const [depth, stdout] of cases) {
      for (const flags of [[`--max-depth=${depth}`], ["--max-depth", depth], [`-d${depth}`], ["-d", depth]]) {
        const result = await run(["--inodes", ...flags, "tree"], {}, { fs });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, "");
      }
    }
    assert.deepEqual(await Promise.all(paths.map(path => statFusePath(fs, path, { followFinal: false }))), before);
    assert.deepEqual(await readFuseFile(fs, "/tree/sub/a"), new TextEncoder().encode("a"));
    assert.equal(await readlinkFusePath(fs, "/tree/zlink"), "sub");
    for (const depth of ["+1", "-1", "-2"]) {
      for (const limits of [{ maxDepth: 1 }, { maxEntries: 2 }, { maxOutputBytes: 2 }]) {
        const result = await run(["--inodes", `--max-depth=${depth}`, "tree"], { limits }, { fs });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        if (limits.maxOutputBytes) assert.ok(Buffer.byteLength(result.stderr) <= limits.maxOutputBytes);
        else assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
      }
    }
  } finally { await fs.destroy(); }
});

test("malformed signed depths fail before traversal", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const checked = trace(fs);
    for (const depth of ["", "+", "-", "++1", "--1", "+-1", "1.5", "1e2", " 1", "9007199254740992", "-9007199254740992"]) {
      const result = await run([`--max-depth=${depth}`], {}, { fs: checked.fs });
      assert.equal(result.exitCode, 1, depth);
      assert.ok(result.stderr.includes("invalid maximum depth"), result.stderr);
    }
    assert.equal(checked.calls.length, 0);
  } finally { await fs.destroy(); }
});

test("synchronous du accepts signed depths and rejects malformed values", () => {
  const nodes: Record<string, SyncDuVfsNode> = {
    "/tree": { type: "directory", size: 0, children: [{ name: "sub", type: "directory", size: 0 }] },
    "/tree/sub": { type: "directory", size: 0 },
  };
  for (const flags of [["--max-depth=+1"], ["--max-depth", "-1"], ["-d-2"], ["-d", "+1"]]) {
    assert.equal(evalSyncDu(["--inodes", ...flags, "tree"], "/", {}, path => nodes[path]),
      flags.join("").includes("+1") ? "1\ttree/sub\n2\ttree\n" : "2\ttree\n");
  }
  for (const value of ["++1", "+-1", "-9007199254740992"]) {
    assert.equal(evalSyncDu(["--inodes", `-d${value}`, "tree"], "/", {}, () => assert.fail("invalid depth must not traverse")), undefined);
  }
});
