import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { FileSystemQuotaError, createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { openFuseFile, readFuseDirectory, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath, mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import type { FuseFileSystem, FuseStat } from "../src/contracts/fuse.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";

function mountedAliases(backend: FuseFileSystem, root = createMemoryFuseFileSystem()) {
  return createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/a", core: backend, readOnly: false },
    { path: "/b", core: backend, readOnly: false },
  ]);
}

for (const operation of ["write", "append", "copy", "link", "symlink", "stream", "publish"] as const) {
  test(`quota counts empty mount aliases before initial ${operation}`, async () => {
    const backend = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
    await writeFuseFile(root, "/source", new Uint8Array(5));
    const mounted = mountedAliases(backend, root);
    if (operation === "link") await writeFuseFile(backend, "/source", new Uint8Array(5));
    const quota = createQuotaFuseFileSystem(mounted, { maxBytes: operation === "link" ? 23 : 13 });
    const data = new Uint8Array(5);
    try {
      await assert.rejects(async () => {
        switch (operation) {
          case "write": return writeFuseFile(quota, "/a/file", data);
          case "append": return writeFuseFile(quota, "/a/file", data, { flag: "a" });
          case "copy": return createNodeFsBridge(quota).copyFile("/source", "/a/file");
          case "link": return linkFusePath(quota, "/a/source", "/a/file");
          case "symlink": return symlinkFusePath(quota, "12345", "/a/file");
          case "stream": return writeFuseFile(quota, "/a/file", (async function* () { yield data; })());
          case "publish": {
            const parent = await resolveFusePath(quota, "/a");
            try { return await quota.publish!(parent.ino, new TextEncoder().encode("file"), (async function* () { yield data; })(), { expected: null }); }
            finally { await parent.forget(); }
          }
        }
      }, FileSystemQuotaError);
      const entries = await readFuseDirectory(backend, "/");
      // Whole-file writes remove their owned creation on a quota refusal;
      // the Node copy operation retains its ordinary empty destination.
      assert.equal(entries.length, operation === "copy" || operation === "link" ? 1 : 0);
      if (operation === "copy") assert.equal((await statFusePath(backend, "/file")).size, 0n);
    } finally { await quota.destroy(); await mounted.destroy(); }
  });
}

for (const operation of ["write", "truncate"] as const) {
  test(`quota meters initial retained handle ${operation} across mounts`, async () => {
    const backend = createMemoryFuseFileSystem(), mounted = mountedAliases(backend);
    const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 8 });
    const file = await openFuseFile(quota, "/a/file", { flag: "wx", access: "readwrite" });
    try {
      await assert.rejects(operation === "write" ? quota.write!(file.ino, file.fh, 0n, new Uint8Array(5)) : quota.setattr!(file.ino, { size: 5n }, file.fh), FileSystemQuotaError);
      assert.equal((await statFusePath(backend, "/file")).size, 0n);
      await quota.write!(file.ino, file.fh, 0n, new Uint8Array(4));
      assert.equal((await statFusePath(mounted, "/b/file")).size, 4n);
    } finally { await file.release(); await quota.destroy(); await mounted.destroy(); }
  });
}

test("quota reserves every alias of a private conditional handle", async () => {
  const { fs: backend, namespace } = await objectPublicationFixture();
  await writeFuseFile(namespace, "/file", new Uint8Array());
  const mounted = mountedAliases(backend), quota = createQuotaFuseFileSystem(mounted, { maxBytes: 8 });
  const file = await openFuseFile(quota, "/a/file", { flag: "r", access: "readwrite" });
  try {
    await assert.rejects(quota.write!(file.ino, file.fh, 0n, new Uint8Array(5)), FileSystemQuotaError);
    await quota.write!(file.ino, file.fh, 0n, new Uint8Array(4));
    await assert.rejects(writeFuseFile(quota, "/other", new Uint8Array(1)), FileSystemQuotaError);
    await quota.flush!(file.ino, file.fh);
    assert.equal((await statFusePath(mounted, "/b/file")).size, 4n);
    await assert.rejects(quota.setattr!(file.ino, { size: 5n }, file.fh), FileSystemQuotaError);
  } finally { await file.release(); }
  try { await assert.rejects(writeFuseFile(quota, "/a/file", new Uint8Array(1), { flag: "a" }), FileSystemQuotaError); }
  finally { await quota.destroy(); await mounted.destroy(); }
});

test("initial publication counts nested aliases and accepts the exact byte boundary", async () => {
  const backend = createMemoryFuseFileSystem();
  await mkdirFusePath(backend, "/nested");
  const mounted = mountedAliases(backend), quota = createQuotaFuseFileSystem(mounted, { maxBytes: 8 });
  const parent = await resolveFusePath(quota, "/a/nested"), name = new TextEncoder().encode("file");
  try {
    await assert.rejects(quota.publish!(parent.ino, name, (async function* () { yield new Uint8Array(5); })(), { expected: null }), FileSystemQuotaError);
    await assert.rejects(statFusePath(backend, "/nested/file"), { code: "ENOENT" });
    const entry = await quota.publish!(parent.ino, name, (async function* () { yield new Uint8Array(4); })(), { expected: null });
    await quota.forget(entry.ino, 1);
    assert.equal((await statFusePath(quota, "/b/nested/file")).size, 4n);
  } finally { await parent.forget(); await quota.destroy(); await mounted.destroy(); }
});

test("initial publication conservatively counts directories without identity evidence", async () => {
  const backend = createMemoryFuseFileSystem(), mounted = mountedAliases(backend);
  const withoutIdentity = (attr: FuseStat) => {
    const result = { ...attr };
    delete result.identityDomain; delete result.dev; delete result.ino;
    return result;
  };
  const opaque: FuseFileSystem = {
    ...mounted,
    async getattr(...args) { return withoutIdentity(await mounted.getattr(...args)); },
    async lookup(...args) { const entry = await mounted.lookup(...args); return { ...entry, attr: withoutIdentity(entry.attr) }; },
    async sameInode(left, right) { return left === right ? true : undefined; },
  };
  const quota = createQuotaFuseFileSystem(opaque, { maxBytes: 8 });
  const parent = await resolveFusePath(quota, "/a");
  try {
    await assert.rejects(quota.publish!(parent.ino, new TextEncoder().encode("file"), (async function* () { yield new Uint8Array(5); })(), { expected: null }), FileSystemQuotaError);
    assert.equal((await readFuseDirectory(backend, "/")).length, 0);
  } finally { await parent.forget(); await quota.destroy(); await mounted.destroy(); }
});
