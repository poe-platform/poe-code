import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseInode } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const denied = (error: unknown) => error instanceof FsError && ["ENOTSUP", "ENOENT", "EACCES"].includes(error.code);

for (const target of ["/file", "file", "/dir", "dir"]) test(`renamed lower link preserves access to its lower-only target ${target}`, async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  await writeFuseFile(lower, "/file", bytes("content"));
  await writeFuseFile(lower, "/dir/file", bytes("content"));
  await symlinkFusePath(lower, target, "/source");
  const overlay = createOverlayFuseFileSystem({ upper, lower }), bridge = createNodeFsBridge(overlay);
  const suffix = target.endsWith("dir") ? "/file" : "";
  try {
    assert.deepEqual(await readFuseFile(overlay, `/source${suffix}`), bytes("content"));
    await renameFusePath(overlay, "/source", "/destination");
    await assert.rejects(statFusePath(overlay, "/source", { followFinal: false }), { code: "ENOENT" });
    assert.equal(await bridge.readlink("/destination"), target);
    assert.deepEqual(await readFuseFile(lower, `/source${suffix}`), bytes("content"));
    assert.deepEqual(await readFuseFile(overlay, suffix ? "/dir/file" : "/file"), bytes("content"));
    await assert.rejects(statFusePath(upper, suffix ? "/dir" : "/file"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(overlay, `/destination${suffix}`), bytes("content"));
    assert.equal(await bridge.readFile(`/destination${suffix}`, "utf8"), "content");
    await bridge.rename("/destination", "/again");
    assert.equal(await bridge.readFile(`/again${suffix}`, "utf8"), "content");
    if (target.startsWith("/")) {
      await bridge.rename("/again", "/dir/destination");
      assert.equal(await bridge.readFile(`/dir/destination${suffix}`, "utf8"), "content");
    }
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const change of ["remove lower link", "replace lower link", "replace upper link", "redirect target", "hide target"] as const)
  test(`renamed lower link rejects ${change}`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("content"));
    await writeFuseFile(lower, "/foreign", bytes("foreign"));
    await writeFuseFile(upper, "/foreign", bytes("foreign"));
    await symlinkFusePath(lower, "file", "/source");
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    try {
      await renameFusePath(overlay, "/source", "/destination");
      assert.deepEqual(await readFuseFile(overlay, "/destination"), bytes("content"));
      if (change === "remove lower link" || change === "replace lower link") {
        await removeFusePath(lower, "/source");
        if (change === "replace lower link") await symlinkFusePath(lower, "file", "/source");
      } else if (change === "replace upper link") {
        await removeFusePath(upper, "/destination");
        await symlinkFusePath(upper, "file", "/destination");
      } else if (change === "redirect target") await symlinkFusePath(upper, "foreign", "/file");
      else await removeFusePath(overlay, "/file");
      await assert.rejects(readFuseFile(overlay, "/destination"), error => denied(error) || error instanceof FsError && error.code === "EAGAIN");
    } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
  });

test("renamed lower directory links still validate the full lower operand", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  await mkdirFusePath(upper, "/dir");
  await writeFuseFile(lower, "/dir/file", bytes("content"));
  await writeFuseFile(upper, "/dir/foreign", bytes("foreign"));
  await symlinkFusePath(lower, "dir", "/source");
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await renameFusePath(overlay, "/source", "/destination");
    assert.deepEqual(await readFuseFile(overlay, "/destination/file"), bytes("content"));
    await assert.rejects(readFuseFile(overlay, "/destination/foreign"), { code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("a relative link move that changes its target rolls back copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir");
  await writeFuseFile(lower, "/file", bytes("content"));
  await writeFuseFile(lower, "/dir/file", bytes("foreign"));
  await symlinkFusePath(lower, "file", "/source");
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await assert.rejects(renameFusePath(overlay, "/source", "/dir/destination"), { code: "ENOTSUP" });
    assert.deepEqual(await readFuseFile(overlay, "/source"), bytes("content"));
    await assert.rejects(statFusePath(overlay, "/dir/destination", { followFinal: false }), { code: "ENOENT" });
    await assert.rejects(statFusePath(upper, "/source", { followFinal: false }), { code: "ENOENT" });
    await assert.rejects(statFusePath(upper, "/dir"), { code: "ENOENT" });
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const readonly of [false, true]) test(`renamed lower link retains its mount boundary, readonly=${readonly}`, async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await writeFuseFile(mounted, "/sub/file", bytes("mounted value"));
  await symlinkFusePath(mounted, "sub", "/source");
  await writeFuseFile(upper, "/file", bytes("foreign"));
  const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mount", core: mounted, readOnly: false }]);
  const lower = readonly ? createReadOnlyFuseFileSystem(mount) : mount;
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await renameFusePath(overlay, "/mount/source", "/mount/destination");
    assert.deepEqual(await readFuseFile(overlay, "/mount/destination/file"), bytes("mounted value"));
    await assert.rejects(statFusePath(upper, "/mount/sub"), { code: "ENOENT" });
    await assert.rejects(readFuseFile(overlay, "/mount/destination/../../file"), denied);
    assert.deepEqual(await readFuseFile(lower, "/mount/source/file"), bytes("mounted value"));
  } finally { await overlay.destroy(); await lower.destroy(); await mount.destroy(); await root.destroy(); await mounted.destroy(); await upper.destroy(); }
});

for (const readonly of [false, true]) test(`mounted directory relocation preserves relative link boundaries, readonly=${readonly}`, async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await writeFuseFile(mounted, "/sub/file", bytes("mounted value"));
  await symlinkFusePath(mounted, "sub", "/link");
  const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mount", core: mounted, readOnly: false }]);
  const lower = readonly ? createReadOnlyFuseFileSystem(mount) : mount;
  await writeFuseFile(upper, "/file", bytes("upper root value"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await renameFusePath(overlay, "/mount", "/moved");
    assert.deepEqual(await readFuseFile(overlay, "/moved/link/file"), bytes("mounted value"));
    await assert.rejects(readFuseFile(overlay, "/moved/link/../../file"), denied);
    await renameFusePath(overlay, "/moved", "/again");
    assert.deepEqual(await readFuseFile(overlay, "/again/link/file"), bytes("mounted value"));
    await assert.rejects(readFuseFile(overlay, "/again/link/../../file"), denied);
    assert.deepEqual(await readFuseFile(lower, "/mount/link/file"), bytes("mounted value"));
    assert.deepEqual(await readFuseFile(upper, "/file"), bytes("upper root value"));
  } finally { await overlay.destroy(); await lower.destroy(); await mount.destroy(); await root.destroy(); await mounted.destroy(); await upper.destroy(); }
});


for (const change of ["source", "destination"] as const) test(`mounted relocation guards the lower ${change} at upper commit`, async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await writeFuseFile(mounted, "/sub/file", bytes("mounted value"));
  await symlinkFusePath(mounted, "sub", "/link");
  const lower = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mount", core: mounted, readOnly: false }]);
  const rename = upper.rename!.bind(upper);
  upper.rename = async (...args) => {
    await writeFuseFile(change === "source" ? mounted : root, change === "source" ? "/new" : "/moved", bytes("concurrent"));
    return rename(...args);
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await assert.rejects(renameFusePath(overlay, "/mount", "/moved"), { code: "EAGAIN" });
    await assert.rejects(statFusePath(upper, "/mount"), { code: "ENOENT" });
    await assert.rejects(statFusePath(upper, "/moved"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(overlay, "/mount/link/file"), bytes("mounted value"));
  } finally { await overlay.destroy(); await lower.destroy(); await root.destroy(); await mounted.destroy(); await upper.destroy(); }
});

test("relocated links retain lower validation and release their lookup proofs after removal", async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await writeFuseFile(mounted, "/sub/file", bytes("mounted value"));
  await symlinkFusePath(mounted, "sub", "/link");
  const references = new Map<FuseInode, number>();
  for (const backing of [root, mounted]) {
    const lookup = backing.lookup.bind(backing), forget = backing.forget.bind(backing);
    backing.lookup = async (...args) => {
      const entry = await lookup(...args);
      references.set(entry.ino, (references.get(entry.ino) ?? 0) + 1);
      return entry;
    };
    backing.forget = async (ino, count) => {
      if (references.has(ino)) references.set(ino, references.get(ino)! - count);
      return forget(ino, count);
    };
  }
  const lower = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/mount", core: mounted, readOnly: false }]);
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await renameFusePath(overlay, "/mount", "/moved");
    await renameFusePath(overlay, "/moved", "/again");
    assert.deepEqual(await readFuseFile(overlay, "/again/link/file"), bytes("mounted value"));
    await removeFusePath(mounted, "/link");
    await assert.rejects(readFuseFile(overlay, "/again/link/file"), { code: "ENOENT" });
    await removeFusePath(overlay, "/again", { recursive: true });
    await overlay.destroy();
    await lower.destroy();
    assert.ok([...references.values()].every(count => count === 0));
  } finally { await overlay.destroy(); await lower.destroy(); await root.destroy(); await mounted.destroy(); await upper.destroy(); }
});


test("renamed publication backups preserve a copied link's lower proof", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/tree/sub", { recursive: true });
  await writeFuseFile(lower, "/tree/sub/file", bytes("value"));
  await symlinkFusePath(lower, "sub", "/tree/link");
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  try {
    await renameFusePath(overlay, "/tree", "/moved");
    const parent = await resolveFusePath(overlay, "/moved");
    const link = await overlay.lookup(parent.ino, bytes("link"));
    try {
      const replacement = await overlay.publishSymlink!(parent.ino, bytes("link"), bytes("sub"), {
        expected: link.attr.revision!,
        backup: { parent: parent.ino, name: bytes("saved"), expected: null, rename: true },
      });
      await overlay.forget(replacement.ino, 1);
    } finally { await overlay.forget(link.ino, 1); await parent.forget(); }
    assert.deepEqual(await readFuseFile(overlay, "/moved/saved/file"), bytes("value"));
    await removeFusePath(lower, "/tree/link");
    await assert.rejects(readFuseFile(overlay, "/moved/saved/file"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(overlay, "/moved/link/file"), bytes("value"));
  } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
