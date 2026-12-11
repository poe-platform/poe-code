import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"]) {
  for (const target of ["missing", "/missing", "missing/child", "/missing/child"]) {
    test(`mkdir preserves dangling symlinks and reports Node errno: ${kind}, ${target}`, async () => {
      const raw = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
      await createNodeFsBridge(raw).symlink(target, "/link");
      const fs = kind === "scoped" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
        : kind === "mounted" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
        : kind === "quota" ? createQuotaFuseFileSystem(raw, { maxBytes: 64 })
        : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: raw, lower: empty })
        : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: raw }) : raw;
      const bridge = createNodeFsBridge(fs);
      try {
        await assert.rejects(bridge.mkdir("/link"), { code: "EEXIST" });
        await assert.rejects(bridge.mkdir("/link", { recursive: true }), { code: "ENOENT" });
        for (const suffix of [".", "..", "child", "./", "../", "child/grandchild"]) {
          await assert.rejects(bridge.mkdir(`/link/${suffix}`), { code: "ENOENT" });
          await assert.rejects(bridge.mkdir(`/link/${suffix}`, { recursive: true }), { code: "ENOTDIR" });
        }
        assert.deepEqual(await bridge.readdir("/"), ["link"]);
        assert.equal(await bridge.readlink("/link"), target);
        await assert.rejects(bridge.lstat("/missing"), { code: "ENOENT" });
        assert.deepEqual(await createNodeFsBridge(empty).readdir("/"), []);
      } finally {
        if (fs !== raw) await fs.destroy();
        await empty.destroy();
        await raw.destroy();
      }
    });
  }
}
