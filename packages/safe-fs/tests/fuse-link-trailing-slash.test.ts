import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem, FuseInode } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/index.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"] as const) {
  for (const operation of ["link", "symlink"] as const) {
    test(`${kind} ${operation} preserves native trailing-slash destination errors`, async () => {
      const raw = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
      const owned: FuseFileSystem[] = [raw, empty];
      try {
        const seed = createNodeFsBridge(raw);
        await seed.mkdir("/dir");
        await seed.writeFile("/source", "x");
        await seed.symlink("dir", "/alias");
        await seed.symlink("absent", "/dangling");
        const core = kind === "scoped" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
          : kind === "mounted" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
          : kind === "quota" ? createQuotaFuseFileSystem(raw, { maxBytes: 64 })
          : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: raw, lower: empty })
          : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: raw }) : raw;
        if (core !== raw) owned.push(core);
        const fs = createNodeFsBridge(core);
        // Independently checked against Linux fs/promises: the final entry is not followed.
        for (const [destination, code] of [
          ["/dir/", "EEXIST"], ["/dir///", "EEXIST"],
          ["/source/", "EEXIST"], ["/alias/", "EEXIST"], ["/dangling/", "EEXIST"],
          ["/absent/", "ENOENT"], ["/absent/../dir/", "ENOENT"],
          ["/source/../dir/", "ENOTDIR"],
        ] as const) {
          await assert.rejects(operation === "link" ? fs.link("/source", destination)
            : fs.symlink("payload", destination), { code });
          assert.deepEqual((await fs.readdir("/")).sort(), ["alias", "dangling", "dir", "source"]);
          assert.deepEqual(await fs.readdir("/dir"), []);
          assert.equal((await fs.lstat("/source")).nlink, 1);
          assert.equal(await fs.readFile("/source", "utf8"), "x");
        }
      } finally {
        for (const core of owned.reverse()) await core.destroy();
      }
    });
  }
}

for (const operation of ["link", "symlink"] as const) {
  test(`${operation} checks the retained parent and releases the refused destination`, async () => {
    const raw = createMemoryFuseFileSystem();
    const seed = createNodeFsBridge(raw);
    let destination: FuseInode | undefined, forgotten = 0;
    try {
      await seed.mkdir("/parent/dir", { recursive: true });
      await seed.writeFile("/source", "x");
      const fs = createNodeFsBridge({ ...raw,
        async lookup(...args: Parameters<typeof raw.lookup>) {
          if (new TextDecoder().decode(args[1]) === "dir") {
            await seed.rename("/parent", "/moved");
            await seed.mkdir("/parent");
            const entry = await raw.lookup(...args);
            destination = entry.ino;
            return entry;
          }
          return raw.lookup(...args);
        },
        async forget(...args: Parameters<typeof raw.forget>) {
          await raw.forget(...args);
          if (args[0] === destination) {
            forgotten += args[1];
            throw new FsError("EIO");
          }
        },
      });
      await assert.rejects(operation === "link" ? fs.link("/source", "/parent/dir/")
        : fs.symlink("payload", "/parent/dir/"), { code: "EEXIST" });
      assert.equal(forgotten, 1);
      assert.deepEqual(await seed.readdir("/parent"), []);
      assert.deepEqual(await seed.readdir("/moved"), ["dir"]);
      assert.equal((await seed.lstat("/source")).nlink, 1);
    } finally { await raw.destroy(); }
  });
}
