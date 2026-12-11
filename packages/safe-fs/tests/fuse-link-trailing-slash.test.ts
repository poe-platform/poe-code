import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem, FuseInode, FusePath, ResolveFusePathOptions } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { BytePath } from "../src/contracts/object.js";
import { linkFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/index.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"] as const) {
  for (const operation of ["link", "symlink"] as const) {
    test(`${kind} ${operation} preserves native trailing-slash and terminal-dot destination errors`, async () => {
      const raw = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
      const owned: FuseFileSystem[] = [raw, empty];
      try {
        const seed = createNodeFsBridge(raw);
        await seed.mkdir("/dir");
        await seed.writeFile("/source", "x");
        await seed.symlink("dir", "/alias");
        await seed.symlink("absent", "/dangling");
        await seed.symlink("loop", "/loop");
        const core = kind === "scoped" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
          : kind === "mounted" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
          : kind === "quota" ? createQuotaFuseFileSystem(raw, { maxBytes: 64 })
          : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: raw, lower: empty })
          : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: raw }) : raw;
        if (core !== raw) owned.push(core);
        const fs = createNodeFsBridge(core);
        // Independently checked against Linux fs/promises: the final entry is not followed.
        const destinations: [string, string][] = [
          ["/dir/", "EEXIST"], ["/dir///", "EEXIST"],
          ["/source/", "EEXIST"], ["/alias/", "EEXIST"], ["/dangling/", "EEXIST"],
          ["/absent/", "ENOENT"], ["/absent/../dir/", "ENOENT"],
          ["/source/../dir/", "ENOTDIR"],
        ];
        for (const suffix of [".", "./", "..", "../"]) {
          for (const [prefix, code] of [
            ["/dir", "EEXIST"], ["/alias", "EEXIST"],
            ["/absent", "ENOENT"], ["/dangling", "ENOENT"],
            ["/source", "ENOTDIR"], ["/loop", "ELOOP"],
            ["/absent/../dir", "ENOENT"], ["/source/../dir", "ENOTDIR"],
          ] as const) destinations.push([`${prefix}/${suffix}`, code]);
        }
        for (const [destination, code] of destinations) {
          await assert.rejects(operation === "link" ? fs.link("/source", destination)
            : fs.symlink("payload", destination), { code }, destination);
          assert.deepEqual((await fs.readdir("/")).sort(), ["alias", "dangling", "dir", "loop", "source"]);
          assert.deepEqual(await fs.readdir("/dir"), []);
          assert.equal((await fs.lstat("/source")).nlink, 1);
          assert.equal(await fs.readFile("/source", "utf8"), "x");
          assert.deepEqual(await createNodeFsBridge(empty).readdir("/"), []);
        }
      } finally {
        for (const core of owned.reverse()) await core.destroy();
      }
    });
  }
}

for (const operation of ["link", "symlink"] as const) {
  test(`${operation} terminal dots preserve search denial, confinement and cancellation`, async () => {
    const raw = createMemoryFuseFileSystem();
    const seed = createNodeFsBridge(raw);
    try {
      await seed.mkdir("/dir");
      await seed.writeFile("/source", "x");
      await seed.writeFile("/dir/source", "x");
      const directory = await raw.lookup(raw.root, new TextEncoder().encode("dir"));
      try {
        const denied = { ...raw, async access(...args: Parameters<typeof raw.access>) {
          if (args[0] === directory.ino) throw new FsError("EACCES");
          return raw.access(...args);
        } };
        const create = (fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}) => operation === "link"
          ? linkFusePath(fs, "/source", path, options) : symlinkFusePath(fs, "payload", path, options);
        for (const suffix of [".", "./", "..", "../"]) {
          const path = new BytePath(new TextEncoder().encode(`/dir/${suffix}`));
          await assert.rejects(create(raw, path), { code: "EEXIST" });
          await assert.rejects(create(denied, path), { code: "EACCES" });
          const reason = new Error("cancelled");
          await assert.rejects(create(raw, path, { signal: AbortSignal.abort(reason) }), error => error === reason);
        }
        await assert.rejects(create(raw, "/..", { root: directory.ino }), { code: "EACCES" });
        await assert.rejects(create(raw, "/.", { root: directory.ino }), { code: "EEXIST" });
      } finally { await raw.forget(directory.ino, 1); }
    } finally { await raw.destroy(); }
  });

  test.each(["/", "/.", "/./", "/..", "/../"])(`${operation} checks the retained parent and releases the refused destination: %s`, async suffix => {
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
      await assert.rejects(operation === "link" ? fs.link("/source", `/parent/dir${suffix}`)
        : fs.symlink("payload", `/parent/dir${suffix}`), { code: "EEXIST" });
      assert.equal(forgotten, 1);
      assert.deepEqual(await seed.readdir("/parent"), []);
      assert.deepEqual(await seed.readdir("/moved"), ["dir"]);
      assert.equal((await seed.lstat("/source")).nlink, 1);
    } finally { await raw.destroy(); }
  });
}
