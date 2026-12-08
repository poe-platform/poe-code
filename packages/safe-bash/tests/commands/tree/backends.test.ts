import assert from "node:assert/strict";
import test from "node:test";
import { treeCommands } from "../../../src/commands/tree/index.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFileSystem } from "../../../src/fs/readonly/index.js";
import { S3FileSystem, MockS3Client } from "../../../src/fs/s3/index.js";
import { Shell } from "../../../src/shell/index.js";
import { quote, seed, shellRun } from "./helpers.js";

for (const backend of ["memory", "readonly", "mount", "overlay", "mock-s3"] as const) {
  test(`actual Shell common traversal on ${backend} (no deployed-provider claim)`, async () => {
    const expected = createMemoryFileSystem(); await seed(expected, false);
    let fs: FileSystem = createMemoryFileSystem(), cwd = "/";
    if (backend === "mock-s3") {
      fs = new S3FileSystem({ transport: new MockS3Client({ buckets: ["tree"], pageSize: 2 }), bucket: "tree", pageSize: 2 });
    }
    await seed(fs, false);
    if (backend === "readonly") fs = createReadOnlyFileSystem(fs);
    if (backend === "mount") { fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/data": fs } }); cwd = "/data"; }
    if (backend === "overlay") fs = createOverlayFileSystem({ lower: fs, upper: createMemoryFileSystem() });
    const shell = new Shell({ fs: fs.fuse!, cwd }).use(treeCommands());
    const baselineShell = new Shell({ cwd, fs: (backend === "mount"
      ? createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/data": expected } }) : expected).fuse! }).use(treeCommands());
    try {
      for (const args of [["-a"], ["-Ji"], ["-d", "-L1"], ["-fi", "-P", "*.txt", "--noreport"]]) {
        const baseline = await baselineShell.exec(`tree ${args.map(quote).join(" ")}`);
        const result = await shell.exec(`tree ${args.map(quote).join(" ")}`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, baseline.stdout);
        assert.equal(result.stderr, "");
      }
    } finally { await shell.dispose(); await baselineShell.dispose(); }
  });
}

test("mount aliases retain distinct traversal domains", async () => {
  const memory = createMemoryFileSystem(); await seed(memory);
  const mounted = createMountFileSystem({ root: memory, mounts: { "/alias": memory } });
  const result = await shellRun(mounted, ["-i", "--noreport"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /recursive, not followed/u);
  assert.equal(result.stdout.split("c.md\n").length - 1, 2);
});
