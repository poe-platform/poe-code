import assert from "node:assert/strict";
import { test } from "vitest";
import { BytePath } from "../src/contracts/object.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"]) {
  test(`unlink refuses terminal-dot directories without changing the namespace: ${kind}`, async () => {
    const raw = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
    const seed = createNodeFsBridge(raw);
    await seed.mkdir("/dir");
    await seed.writeFile("/file", "unchanged");
    await seed.writeFile("/dir/child", "retained");
    await seed.symlink("/dir", "/link");
    await seed.symlink("/missing", "/dangling");
    await seed.symlink("/loop", "/loop");
    const fs = kind === "scoped" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
      : kind === "mounted" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
      : kind === "quota" ? createQuotaFuseFileSystem(raw, { maxBytes: 64 })
      : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: raw, lower: empty })
      : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: raw }) : raw;
    const bridge = createNodeFsBridge(fs);
    try {
      const names = await bridge.readdir("/");
      for (const suffix of [".", "./", "..", "../"]) {
        for (const prefix of ["/dir", "/link"]) {
          const path = `${prefix}/${suffix}`;
          await assert.rejects(bridge.unlink(path), { code: "EISDIR" });
          await assert.rejects(bridge.rm(path, { recursive: true }), { code: "EINVAL" });
          await assert.rejects(bridge.rm(path, { recursive: true, force: true }), { code: "EINVAL" });
        }
        for (const [prefix, code] of [
          ["/missing", "ENOENT"], ["/dangling", "ENOENT"],
          ["/file", "ENOTDIR"], ["/loop", "ELOOP"],
          ["/missing/../dir", "ENOENT"], ["/file/../dir", "ENOTDIR"],
        ]) {
          await assert.rejects(bridge.unlink(`${prefix}/${suffix}`), { code });
        }
      }
      assert.deepEqual(await bridge.readdir("/"), names);
      assert.deepEqual(await bridge.readdir("/dir"), ["child"]);
      assert.equal(await bridge.readFile("/file", "utf8"), "unchanged");
      assert.equal(await bridge.readFile("/dir/child", "utf8"), "retained");
      assert.deepEqual(await createNodeFsBridge(empty).readdir("/"), []);
    } finally {
      if (fs !== raw) await fs.destroy();
      await empty.destroy();
      await raw.destroy();
    }
  });
}

test("terminal-dot byte paths refuse nonrecursive removal and preserve cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge(fs);
  try {
    await bridge.mkdir("/dir");
    for (const suffix of [".", "./", "..", "../"]) {
      const path = new BytePath(new TextEncoder().encode(`/dir/${suffix}`));
      await assert.rejects(removeFusePath(fs, path), { code: "EISDIR" });
      await assert.rejects(removeFusePath(fs, path, { force: true }), { code: "EISDIR" });
      const reason = new Error("cancelled");
      await assert.rejects(removeFusePath(fs, path, { signal: AbortSignal.abort(reason) }), error => error === reason);
    }
    assert.deepEqual(await bridge.readdir("/"), ["dir"]);
  } finally { await fs.destroy(); }
});
