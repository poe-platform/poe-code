import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test, onTestFinished } from "vitest";
import { createTrackedMemoryFuseFileSystem as createMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";
import { mkdirFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseDirectory, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

test("failed native writes do not keep a discarded tenant directory alive", () => {
  execFileSync(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { setImmediate } from "node:timers/promises";
    import { createMemoryFuseFileSystem } from "./packages/safe-fs/src/fs/memory/index.ts";
    import { resolveFuseIdentity } from "./packages/safe-fs/src/fs/fuse-identity.ts";
    import { mkdirFusePath } from "./packages/safe-fs/src/fs/fuse-path-mutations.ts";
    import { openFuseFile, writeFuseFile } from "./packages/safe-fs/src/fs/fuse-runtime.ts";
    const checks = [];
    for (const destroy of [false, true]) for (const operation of ["open", "write", "publish"]) {
      for (const code of ["EACCES", "ENOSPC", "EFBIG"]) {
        if (operation === "open" && code === "EFBIG") continue;
        checks.push({ label: operation + "/" + code + "/destroy=" + destroy, weak: await (async () => {
          const fs = createMemoryFuseFileSystem(code === "ENOSPC" ? { maxMetadataUnits: 3 }
            : code === "EFBIG" ? { maxFileBytes: 0 } : {});
          await mkdirFusePath(fs, "/dir", { mode: code === "EACCES" ? 0o555 : 0o755 });
          const directory = await fs.lookup(fs.root, new TextEncoder().encode("dir"));
          const weak = new WeakRef((await resolveFuseIdentity(fs, directory.ino, {})).node.entries);
          await assert.rejects(async () => {
            if (operation === "open") await openFuseFile(fs, "/dir/missing", { flag: "w" });
            else if (operation === "write") await writeFuseFile(fs, "/dir/missing", Uint8Array.of(1));
            else await fs.publish(directory.ino, new TextEncoder().encode("missing"),
              (async function* () { yield Uint8Array.of(1); })(), { expected: null });
          }, { code });
          await fs.forget(directory.ino, 1);
          if (destroy) await fs.destroy();
          return weak;
        })() });
      }
    }
    // Let every async case settle before collecting its otherwise unreachable store.
    await setImmediate();
    globalThis.gc();
    for (const { weak, label } of checks) assert.equal(weak.deref(), undefined, label);
  `], { cwd: process.cwd(), stdio: "pipe" });
});

test("failed redirect followed by directory growth preserves every entry", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/dir", { mode: 0o555 });
  await assert.rejects(openFuseFile(fs, "/dir/file_0", { flag: "w" }), { code: "EACCES" });
  await setattrFusePath(fs, "/dir", { mode: 0o755 });
  for (let i = 0; i < 65; i++) await mkdirFusePath(fs, `/dir/sub_${i}`);
  await mkdirFusePath(fs, "/dir/file_0");
  assert.equal((await readFuseDirectory(fs, "/dir")).length, 66);
  for (const name of ["file_0", ...Array.from({ length: 65 }, (_, i) => `sub_${i}`)])
    assert.equal((await statFusePath(fs, `/dir/${name}`)).type, "directory");
});

for (const code of ["EACCES", "ENOSPC", "EFBIG"]) {
  test(`failed ${code} publication refunds admission without inserting a file`, async () => {
    const fs = createMemoryFuseFileSystem(code === "ENOSPC" ? { maxMetadataUnits: 3 }
      : code === "EFBIG" ? { maxFileBytes: 0 } : {});
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/dir", { mode: code === "EACCES" ? 0o555 : 0o755 });
    const parent = await fs.lookup(fs.root, new TextEncoder().encode("dir"));
    const before = memoryUsage(fs);
    await assert.rejects(fs.publish!(parent.ino, new TextEncoder().encode("missing"), (async function* () {
      yield Uint8Array.of(1);
    })(), { expected: null }), { code });
    assert.deepEqual(memoryUsage(fs), before);
    await assert.rejects(fs.lookup(parent.ino, new TextEncoder().encode("missing")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1);
    await fs.destroy();
  });
}

for (const mutation of ["mkdir", "symlink", "rename"] as const) {
  test(`failed creation preserves colliding entries after ${mutation}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/dir", { mode: 0o555 });
    await assert.rejects(writeFuseFile(fs, "/dir/foo", Uint8Array.of(1)), { code: "EACCES" });
    await setattrFusePath(fs, "/dir", { mode: 0o755 });
    await mkdirFusePath(fs, "/dir/bar_80");
    if (mutation === "mkdir") await mkdirFusePath(fs, "/dir/foo");
    else if (mutation === "symlink") await symlinkFusePath(fs, "/dir/bar_80", "/dir/foo");
    else {
      await mkdirFusePath(fs, "/source");
      await renameFusePath(fs, "/source", "/dir/foo");
    }
    assert.deepEqual((await readFuseDirectory(fs, "/dir")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["bar_80", "foo"]);
    assert.equal((await statFusePath(fs, "/dir/bar_80")).type, "directory");
    assert.equal((await statFusePath(fs, "/dir/foo")).type, "directory");
  });
}
