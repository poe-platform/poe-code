import { accessFusePath, resolveFusePath, readFuseFileStream, realpathFusePath, renameFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { collectBytes, FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { decode, encode, errno, fixture, immutable, snapshot, wrapped } from "./helpers.js";

const unsupported = (error: unknown): boolean => error instanceof FsError && ["ENOTSUP", "ENOENT", "EACCES"].includes(error.code);

async function scoped(context: TestContext, opaque: boolean, mountedTarget = true, rootTarget = true) {
  const root = createMemoryFuseFileSystem();
  const mounted = createMemoryFuseFileSystem();
  if (rootTarget) await writeFuseFile(root, "/file", encode("root value"));
  if (mountedTarget) await writeFuseFile(mounted, "/file", encode("mounted value"));
  await symlinkFusePath(mounted, "/file", "/link");
  const rootBefore = await snapshot(root);
  const mountedBefore = await snapshot(mounted);
  const protectedRoot = immutable(root);
  const protectedMounted = immutable(mounted);
  const mount = createMountFuseFileSystem([{path:'/',core:protectedRoot.lower,readOnly:false},{path:"/mount",core:protectedMounted.lower,readOnly:false}]);
  const lower = opaque ? createReadOnlyFuseFileSystem(mount) : mount;
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  context.after(async () => {
    assert.deepEqual(protectedRoot.mutations, []);
    assert.deepEqual(protectedMounted.mutations, []);
    assert.deepEqual(await snapshot(root), rootBefore);
    assert.deepEqual(await snapshot(mounted), mountedBefore);
  });
  return { overlay, upper, lower };
}

for (const opaque of [false, true]) {
  const name = opaque ? "opaque ReadOnly(Mount)" : "Mount";

  test(`${name}: absolute scoped link never reads the wrong root backend`, async (context) => {
    const { overlay, lower } = await scoped(context, opaque);
    assert.equal(await readlinkFusePath(lower, "/mount/link"), "/file");
    assert.equal(decode(await readFuseFile(lower, "/mount/link")), "mounted value");
    await assert.rejects(readFuseFile(overlay, "/mount/link"), unsupported);
    await assert.rejects(statFusePath(overlay, "/mount/link"), unsupported);
    await assert.rejects(realpathFusePath(overlay, "/mount/link"), unsupported);
    assert.equal(decode(await readFuseFile(overlay, "/file")), "root value");
    assert.equal((await statFusePath(overlay, "/mount/link", { followFinal: false })).type, "symlink");
    assert.equal(await readlinkFusePath(overlay, "/mount/link"), "/file");
  });

  test(`${name}: dangling mounted target cannot fall back to existing root data`, async (context) => {
    const { overlay } = await scoped(context, opaque, false);
    await assert.rejects(readFuseFile(overlay, "/mount/link"), unsupported);
    await assert.rejects(writeFuseFile(overlay, "/mount/link", encode("bad")), unsupported);
    assert.equal(decode(await readFuseFile(overlay, "/file")), "root value");
  });

  test(`${name}: upper-only target does not prove an ambiguous link namespace`, async (context) => {
    const { overlay, upper } = await scoped(context, opaque, false, false);
    await writeFuseFile(upper, "/file", encode("upper root value"));
    await mkdirFusePath(upper, "/mount");
    await writeFuseFile(upper, "/mount/file", encode("upper mounted value"));
    await assert.rejects(readFuseFile(overlay, "/mount/link"), unsupported);
    await assert.rejects(writeFuseFile(overlay, "/mount/link", encode("bad"), { flag: "a" }), unsupported);
    assert.equal(decode(await readFuseFile(upper, "/file")), "upper root value");
    assert.equal(decode(await readFuseFile(upper, "/mount/file")), "upper mounted value");
  });

  test(`${name}: ambiguous lower link cannot acquire new semantics through copy-up`, async (context) => {
    const { overlay, upper } = await scoped(context, opaque);
    await assert.rejects(renameFusePath(overlay, "/mount/link", "/moved"), unsupported);
    await assert.rejects(statFusePath(upper, "/moved", {followFinal:false}), errno("ENOENT"));
    await assert.rejects(statFusePath(upper, "/mount/link", {followFinal:false}), errno("ENOENT"));
    await assert.rejects(renameFusePath(overlay, "/mount", "/moved-directory"), unsupported);
    await assert.rejects(statFusePath(upper, "/moved-directory", {followFinal:false}), errno("ENOENT"));
    await assert.rejects(readFuseFile(overlay, "/mount/link"), unsupported);
  });

  test(`${name}: followed-link mutations and streams reject before touching root data`, async (context) => {
    const { overlay, upper } = await scoped(context, opaque);
    let consumed = false;
    const operations = [
      () => writeFuseFile(overlay, "/mount/link", encode("bad")),
      () => writeFuseFile(overlay, "/mount/link", encode("bad"), { flag: "a" }),
      () => setattrFusePath(overlay, "/mount/link", { size: BigInt(0) }),
      () => setattrFusePath(overlay, "/mount/link", { mode: 0o600 }),
      () => setattrFusePath(overlay, "/mount/link", { atimeNs: 1n, mtimeNs: 2n }),
      async () => writeFuseFile(overlay, "/copy", await readFuseFile(overlay, "/mount/link")),
      async () => writeFuseFile(overlay, "/mount/link", await readFuseFile(overlay, "/file")),
      () => accessFusePath(overlay, "/mount/link", 2),
      () => collectBytes(readFuseFileStream(overlay, "/mount/link"), { maxBytes: 100 }),
      () => writeFuseFile(overlay, "/mount/link", (async function* () { consumed = true; yield encode("bad"); })()),
    ];
    for (const operation of operations) await assert.rejects(operation(), unsupported);
    assert.equal(consumed, false);
    assert.deepEqual(await readFuseDirectory(upper, "/"), []);
    assert.equal(decode(await readFuseFile(overlay, "/file")), "root value");
  });

  test(`${name}: an upper file or provable upper link shadows the ambiguous lower link`, async (context) => {
    const { overlay, upper } = await scoped(context, opaque);
    await mkdirFusePath(upper, "/mount");
    await writeFuseFile(upper, "/mount/link", encode("upper file"));
    assert.equal(decode(await readFuseFile(overlay, "/mount/link")), "upper file");
    await removeFusePath(upper, "/mount/link");
    await writeFuseFile(upper, "/target", encode("upper target"));
    await symlinkFusePath(upper, "/target", "/mount/link");
    assert.equal(decode(await readFuseFile(overlay, "/mount/link")), "upper target");
    await writeFuseFile(overlay, "/mount/link", encode("!"), { flag: "a" });
    assert.equal(decode(await readFuseFile(upper, "/target")), "upper target!");
  });
}

test("matching backend realpaths through an alias cannot authorize a wrong upper override", async (context) => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/mount");
  await writeFuseFile(storage, "/mount/file", encode("mounted value"));
  await symlinkFusePath(storage, "/mount/file", "/mount/link");
  await symlinkFusePath(storage, "/mount/file", "/file");
  const original = await resolveFusePath(storage, "/mount/link", { followFinal: false });
  context.after(original.forget);
  const lower = wrapped(immutable(storage).lower, { readlink: async (ino, options) =>
    ino === original.ino ? encode("/file") : storage.readlink(ino, options),
  });
  assert.equal(await realpathFusePath(lower, "/mount/link"), await realpathFusePath(lower, "/file"));
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", encode("wrong upper value"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(readFuseFile(overlay, "/mount/link"), unsupported);
  await assert.rejects(renameFusePath(overlay, "/mount/link", "/copied-link"), unsupported);
  assert.equal(decode(await readFuseFile(upper, "/file")), "wrong upper value");
});

test("directory-link suffix traversal cannot escape an opaque mount boundary", async () => {
  const root = createMemoryFuseFileSystem();
  const mounted = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/file", encode("root value"));
  await mkdirFusePath(mounted, "/sub");
  await symlinkFusePath(mounted, "sub", "/link");
  const lower = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/mount",core:mounted,readOnly:false}]));
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(readFuseFile(overlay, "/mount/link/../../file"), unsupported);
  await assert.rejects(writeFuseFile(overlay, "/mount/link/../../file", encode("bad")), unsupported);
  await assert.rejects(mkdirFusePath(overlay, "/mount/link/../../created", { recursive: true }), unsupported);
  await assert.rejects(statFusePath(upper, "/created", {followFinal:false}), errno("ENOENT"));
  assert.equal(decode(await readFuseFile(root, "/file")), "root value");
});

test("copy-up and repeated relocation retain opaque lower directory-link boundaries", async () => {
  const root = createMemoryFuseFileSystem();
  const mounted = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await writeFuseFile(mounted, "/sub/file", encode("mounted value"));
  await symlinkFusePath(mounted, "sub", "/link");
  const lower = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/mount",core:mounted,readOnly:false}]));
  const upper = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", encode("upper root value"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await renameFusePath(overlay, "/mount", "/moved");
  assert.equal(decode(await readFuseFile(overlay, "/moved/link/file")), "mounted value");
  await assert.rejects(readFuseFile(overlay, "/moved/link/../../file"), unsupported);
  await renameFusePath(overlay, "/moved", "/again");
  assert.equal(decode(await readFuseFile(overlay, "/again/link/file")), "mounted value");
  await assert.rejects(readFuseFile(overlay, "/again/link/../../file"), unsupported);
});

test("relative symlink relocation rejects an unprovable change to an external target", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await mkdirFusePath(lower, "/tree");
    await mkdirFusePath(lower, "/destination");
    await writeFuseFile(lower, "/outside", encode("outside"));
    await symlinkFusePath(lower, "../outside", "/tree/link");
  });
  await assert.rejects(renameFusePath(overlay, "/tree", "/destination/moved"), unsupported);
  assert.equal(await readlinkFusePath(overlay, "/tree/link"), "../outside");
  await assert.rejects(statFusePath(overlay, "/destination/moved", { followFinal: false }), errno("ENOENT"));
});

test("cancellation at link publication cannot omit its lower validation origin", async () => {
  const root = createMemoryFuseFileSystem();
  const mounted = createMemoryFuseFileSystem();
  await mkdirFusePath(mounted, "/sub");
  await symlinkFusePath(mounted, "sub", "/link");
  const lower = createReadOnlyFuseFileSystem(createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/mount",core:mounted,readOnly:false}]));
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/mount/sub", { recursive: true });
  await writeFuseFile(storage, "/file", encode("root value"));
  const controller = new AbortController();
  const upper = wrapped(storage, {}), publishLink = upper.symlink!.bind(upper);
  upper.symlink = async (parent, name, target, options) => {
    const published = await publishLink(parent, name, target, options);
    if (decode(name) === "link") controller.abort(new Error("cancel after publication"));
    return published;
  };
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await assert.rejects(renameFusePath(overlay, "/mount/link", "/moved", { signal: controller.signal }), (error: unknown) => error === controller.signal.reason);
  assert.equal((await statFusePath(storage, "/mount/link", { followFinal: false })).type, "symlink");
  await assert.rejects(readFuseFile(overlay, "/mount/link/../../file"), unsupported);
  assert.equal(decode(await readFuseFile(storage, "/file")), "root value");
});

test("single-root links retain upper precedence, whiteouts, and target copy-up", async (context) => {
  const { overlay, upper } = await fixture(context, async (lower, upper) => {
    await writeFuseFile(lower, "/target", encode("lower"));
    await symlinkFusePath(lower, "/target", "/link");
    await writeFuseFile(upper, "/target", encode("upper"));
  });
  assert.equal(decode(await readFuseFile(overlay, "/link")), "upper");
  await writeFuseFile(overlay, "/link", encode("!"), { flag: "a" });
  assert.equal(decode(await readFuseFile(upper, "/target")), "upper!");
  await removeFusePath(overlay, "/target");
  await assert.rejects(readFuseFile(overlay, "/link"), errno("ENOENT"));
  await writeFuseFile(overlay, "/link", encode("recreated"));
  assert.equal(decode(await readFuseFile(overlay, "/target")), "recreated");
});

test("single-root symlink chains resolve when the backend confirms the final namespace", async (context) => {
  const { overlay } = await fixture(context, async (lower) => {
    await writeFuseFile(lower, "/target", encode("value"));
    await symlinkFusePath(lower, "/target", "/second");
    await symlinkFusePath(lower, "/second", "/first");
  });
  assert.equal(decode(await readFuseFile(overlay, "/first")), "value");
  await writeFuseFile(overlay, "/first", encode("!"), { flag: "a" });
  assert.equal(decode(await readFuseFile(overlay, "/target")), "value!");
});

test("upper symlink override that changes a lower link's unprovable route rejects", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await writeFuseFile(lower, "/target", encode("lower"));
    await symlinkFusePath(lower, "/target", "/link");
    await writeFuseFile(upper, "/other", encode("upper"));
    await symlinkFusePath(upper, "/other", "/target");
  });
  await assert.rejects(readFuseFile(overlay, "/link"), unsupported);
  assert.equal(decode(await readFuseFile(overlay, "/target")), "upper");
});

test("cross-layer-only targets reject while upper-owned dangling targets can be created", async (context) => {
  const { overlay } = await fixture(context, async (lower, upper) => {
    await symlinkFusePath(lower, "/upper-only", "/lower-link");
    await writeFuseFile(upper, "/upper-only", encode("upper"));
    await writeFuseFile(lower, "/lower-only", encode("lower"));
    await symlinkFusePath(upper, "/lower-only", "/upper-link");
  });
  await assert.rejects(readFuseFile(overlay, "/lower-link"), unsupported);
  await assert.rejects(readFuseFile(overlay, "/upper-link"), unsupported);
  await symlinkFusePath(overlay, "/created-later", "/dangling");
  await writeFuseFile(overlay, "/dangling", encode("created through link"));
  assert.equal(decode(await readFuseFile(overlay, "/created-later")), "created through link");
  await writeFuseFile(overlay, "/created-later", encode("created"));
  assert.equal(decode(await readFuseFile(overlay, "/dangling")), "created");
});

test("backend validation errors cannot fall through to content reads", async () => {
  const storage = createMemoryFuseFileSystem();
  await writeFuseFile(storage, "/file", encode("value"));
  await symlinkFusePath(storage, "/file", "/link");
  let reads = 0;
  const lower: FuseFileSystem = wrapped(immutable(storage).lower, {
    confirmFollow: async () => { throw new FsError("EIO"); },
    read: async (ino, fh, offset, size, options) => { reads++; return storage.read(ino, fh, offset, size, options); },
  });
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower });
  await assert.rejects(readFuseFile(overlay, "/link"), errno("EIO"));
  assert.equal(reads, 0);
});

test("backend delegates are private and cannot be replaced through ordinary properties", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(upper, "/file", encode("upper"));
  await writeFuseFile(lower, "/file", encode("lower"));
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  assert.equal(Reflect.get(overlay, "upper"), undefined);
  assert.equal(Reflect.get(overlay, "lower"), undefined);
  Reflect.set(overlay, "upper", lower);
  Reflect.set(overlay, "lower", upper);
  assert.equal(decode(await readFuseFile(overlay, "/file")), "upper");
});
