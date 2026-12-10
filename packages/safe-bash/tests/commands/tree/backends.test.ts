import { type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { treeCommands } from "../../../src/commands/tree/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { createS3FuseFileSystem, MockS3Client } from "../../../src/fs/s3/index.js";
import { Shell } from "../../../src/shell/index.js";
import { quote, seed, shellRun } from "./helpers.js";

for (const backend of ["memory", "readonly", "mount", "overlay", "mock-s3"] as const) {
  test(`actual Shell common traversal on ${backend} (no deployed-provider claim)`, async () => {
    const expected = createMemoryFuseFileSystem(); await seed(expected, false);
    let fs: FuseFileSystem = createMemoryFuseFileSystem(), cwd = "/";
    if (backend === "mock-s3") {
      fs = createS3FuseFileSystem({ transport: new MockS3Client({ buckets: ["tree"], pageSize: 2 }), bucket: "tree", pageSize: 2 });
    }
    await seed(fs, false);
    if (backend === "readonly") fs = createReadOnlyFuseFileSystem(fs);
    if (backend === "mount") { fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:fs,readOnly:false}]); cwd = "/data"; }
    if (backend === "overlay") fs = createOverlayFuseFileSystem({ lower: fs, upper: createMemoryFuseFileSystem() });
    const shell = new Shell({ fs: fs, cwd }).use(treeCommands());
    const baselineShell = new Shell({ cwd, fs: (backend === "mount"
      ? createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/data",core:expected,readOnly:false}]) : expected) }).use(treeCommands());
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

test("mount aliases identify the same active directory", async () => {
  const memory = createMemoryFuseFileSystem(); await seed(memory);
  const mounted = createMountFuseFileSystem([{path:'/',core:memory,readOnly:false},{path:"/alias",core:memory,readOnly:false}]);
  const result = await shellRun(mounted, ["-i", "--noreport"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /recursive, not followed/u);
  assert.equal(result.stdout.split("c.md\n").length - 1, 1);
});
