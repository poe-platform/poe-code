import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { FsError } from "../src/contracts/errors.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"]) {
  test(`mkdir resolves terminal dots before reporting an existing directory: ${kind}`, async () => {
    const raw = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
    const original = createNodeFsBridge(raw);
    await original.mkdir("/dir");
    await original.writeFile("/file", "unchanged");
    await original.symlink("/dir", "/link");
    await original.symlink("/missing", "/dangling");
    await original.symlink("/loop", "/loop");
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
          await assert.rejects(bridge.mkdir(`${prefix}/${suffix}`), { code: "EEXIST" });
        }
        for (const [prefix, code] of [["/missing", "ENOENT"], ["/dangling", "ENOENT"], ["/file", "ENOTDIR"], ["/loop", "ELOOP"]]) {
          await assert.rejects(bridge.mkdir(`${prefix}/${suffix}`), { code });
        }
      }
      assert.deepEqual(await bridge.readdir("/"), names);
      assert.deepEqual(await bridge.readdir("/dir"), []);
      assert.equal(await bridge.readFile("/file", "utf8"), "unchanged");
      assert.deepEqual(await createNodeFsBridge(empty).readdir("/"), []);
    } finally {
      if (fs !== raw) await fs.destroy();
      await empty.destroy();
      await raw.destroy();
    }
  });
}

test("mkdir terminal dots preserve search denial, confinement and cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  const directory = await fs.lookup(fs.root, new TextEncoder().encode("dir"));
  const denied = new Proxy(fs, { get(target, property) {
    if (property === "access") return async () => { throw new FsError("EACCES"); };
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  try {
    for (const suffix of [".", ".."]) {
      await assert.rejects(mkdirFusePath(denied, `/dir/${suffix}`), { code: "EACCES" });
      const reason = new Error("cancelled");
      await assert.rejects(mkdirFusePath(fs, `/dir/${suffix}`, { signal: AbortSignal.abort(reason) }), error => error === reason);
    }
    await assert.rejects(mkdirFusePath(fs, "/..", { root: directory.ino }), { code: "EACCES" });
    await assert.rejects(mkdirFusePath(fs, "/.", { root: directory.ino }), { code: "EEXIST" });
  } finally {
    await fs.forget(directory.ino, 1);
    await fs.destroy();
  }
});
