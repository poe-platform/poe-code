import assert from "node:assert/strict";
import { test } from "node:test";
import type { FuseFileSystem } from "../../safe-fs/src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../safe-fs/src/fs/overlay/index.js";
import { statFusePath, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (s: string) => new TextEncoder().encode(s);
async function changes(fs: FuseFileSystem) {
  const before = await statFusePath(fs, "/file");
  assert.equal(typeof before.changeVersion, "bigint");
  assert.equal((await statFusePath(fs, "/file")).changeVersion, before.changeVersion);
  await writeFuseFile(fs, "/file", bytes("edit"));
  const after = await statFusePath(fs, "/file");
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.equal(after.ctimeNs, before.ctimeNs);
  assert.ok(after.identityDomain !== before.identityDomain || after.dev !== before.dev
    || after.ino !== before.ino || after.changeVersion !== before.changeVersion);
  assert.equal((await statFusePath(fs, "/file")).changeVersion, after.changeVersion);
}
for (const kind of ["memory", "mount", "overlay"] as const) test(`${kind} display version distinguishes same-tick equal-size writes`, async () => {
  const clock = Date.now; Date.now = () => 1700000000000;
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  let fs = lower;
  try {
    await writeFuseFile(lower, "/file", bytes("data"));
    if (kind === "mount") fs = createMountFuseFileSystem([{path: "/", core: lower}]);
    if (kind === "overlay") fs = createOverlayFuseFileSystem({lower, upper});
    assert.equal((await statFusePath(fs, "/file")).changeVersion, (await statFusePath(lower, "/file")).changeVersion);
    await changes(fs);
    await changes(fs);
    if (kind === "overlay") assert.equal((await statFusePath(fs, "/file")).changeVersion, (await statFusePath(upper, "/file")).changeVersion);
  } finally {
    Date.now = clock;
    if (fs !== lower) await fs.destroy();
    await upper.destroy(); await lower.destroy();
  }
});
