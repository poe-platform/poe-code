import { expect, test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { toByteSource } from "../src/contracts/io.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, readFuseFileStream, readFuseDirectory, writeFuseFile, resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";
import { rootFuseFileSystem } from "../src/fs/fuse-rooted.js";

const bytes = (text: string) => new TextEncoder().encode(text);
async function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/work");
  await writeFuseFile(lower, "/work/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  const parent = await resolveFusePath(fs, "/work");
  const destination = await fs.lookup(parent.ino, bytes("file"));
  const stage = await fs.mkdir!(parent.ino, bytes(".patch"), 0o700, { ownCleanup: true, ancestors: parent.ancestors });
  await writeFuseFile(fs, "/work/.patch/file", bytes("changed"));
  return { fs, upper, lower, parent, destination, stage };
}

test("overlay publishes streamed stages, retains logical parents and cleans owned stages", async () => {
  const { fs, lower, parent, destination, stage } = await fixture();
  expect((await fs.getattr(parent.ino)).atomicPublication).toBe(true);
  expect((await resolveFusePath(fs, "/work")).ino).toBe(parent.ino);
  await fs.publish!(parent.ino, bytes("file"), readFuseFileStream(fs, "/work/.patch/file"), { expected: destination.attr.revision!, ancestors: parent.ancestors });
  await stage.cleanup!.remove();
  expect(await readFuseFile(fs, "/work/file")).toEqual(bytes("changed"));
  expect(await readFuseFile(lower, "/work/file")).toEqual(bytes("original"));
  expect((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["file"]);
});

for (const layer of ["upper", "lower"] as const) {
  for (const target of ["parent", "file"] as const) {
    test(`publication refuses ${layer} ${target} replacement`, async () => {
      const data = await fixture(), backend = data[layer];
      const { fs, parent, destination } = data;
      if (target === "parent") {
        await renameFusePath(backend, "/work", "/old-work");
        await mkdirFusePath(backend, "/work");
      }
      await writeFuseFile(backend, "/work/file", bytes("foreign"));
      await expect(fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("changed")), { expected: destination.attr.revision!, ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
      expect(await readFuseFile(backend, "/work/file")).toEqual(bytes("foreign"));
    });
  }
}

test("rooted lower removal publishes a whiteout and leaves lower bytes intact", async () => {
  const { fs, lower, parent, stage } = await fixture();
  await stage.cleanup!.remove();
  await removeFusePath(rootFuseFileSystem(fs, parent), "/file");
  await expect(statFusePath(fs, "/work/file")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(lower, "/work/file")).toEqual(bytes("original"));
});

for (const layer of ["upper", "lower"] as const) {
  test(`guarded removal refuses a ${layer} ancestor symlink swap`, async () => {
    const data = await fixture(), { fs, parent, destination } = data;
    await renameFusePath(data[layer], "/work", "/old-work");
    await symlinkFusePath(data[layer], "/old-work", "/work");
    await expect(fs.unlink!(parent.ino, bytes("file"), { expected: destination.attr.revision!, ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
    expect((await statFusePath(data[layer], "/work", { followFinal: false })).type).toBe("symlink");
    expect(await readFuseFile(data.lower, layer === "lower" ? "/old-work/file" : "/work/file")).toEqual(bytes("original"));
  });
}

test("cancellation leaves destination untouched and permits owned cleanup", async () => {
  const { fs, parent, destination, stage } = await fixture();
  const reason = new Error("cancelled");
  await expect(fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("changed")), { expected: destination.attr.revision!, ancestors: parent.ancestors, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  await stage.cleanup!.remove();
  expect(await readFuseFile(fs, "/work/file")).toEqual(bytes("original"));
});

test("unknown native layers refuse atomic composition before consuming a source", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("original"));
  const fs = createOverlayFuseFileSystem({ lower: { ...lower }, upper });
  try {
    const destination = await fs.lookup(fs.root, bytes("file"));
    let consumed = false;
    await expect(fs.publish!(fs.root, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(), { expected: destination.attr.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(consumed).toBe(false);
    expect(await readFuseDirectory(upper, "/")).toEqual([]);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("logical directory inodes belong to the overlay namespace", async () => {
  const { fs, upper, lower, parent } = await fixture();
  const upperParent = await resolveFusePath(upper, "/work"), lowerParent = await resolveFusePath(lower, "/work");
  expect(parent.ino).not.toBe(upperParent.ino);
  expect(parent.ino).not.toBe(lowerParent.ino);
  const handle = await fs.opendir(parent.ino);
  await parent.forget();
  expect((await fs.readdir(parent.ino, handle, 0n, 10)).entries.length).toBeGreaterThan(0);
  await fs.releasedir(parent.ino, handle);
  await upperParent.forget(); await lowerParent.forget();
});

for (const target of ["directory", "file"] as const) {
  test(`cleanup preserves a foreign staging ${target}`, async () => {
    const { fs, upper, stage } = await fixture();
    const file = target === "file" ? await fs.create!(stage.ino, bytes("file"), { flag: "a", access: "write", ownCleanup: true }) : undefined;
    if (file) await fs.release(file.ino, file.fh);
    const name = target === "directory" ? "/work/.patch" : "/work/.patch/file";
    await renameFusePath(upper, name, `${name}-foreign`);
    if (target === "directory") await mkdirFusePath(upper, name);
    else await writeFuseFile(upper, name, bytes("foreign"));
    await expect((file?.cleanup ?? stage.cleanup)!.remove()).rejects.toMatchObject({ code: "EAGAIN" });
    if (file) await stage.cleanup!.close();
    expect((await statFusePath(upper, name)).type).toBe(target);
    expect((await statFusePath(fs, name)).type).toBe(target);
  });
}

test("failed upper removal cannot hide the selected entry", async () => {
  const { fs, upper, parent, destination, stage } = await fixture();
  await fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("changed")), { expected: destination.attr.revision! });
  await stage.cleanup!.remove();
  const high = await resolveFusePath(upper, "/work");
  await upper.setattr!(high.ino, { mode: 0o500 }); await high.forget();
  await expect(fs.unlink!(parent.ino, bytes("file"))).rejects.toMatchObject({ code: "EACCES" });
  expect(await readFuseFile(fs, "/work/file")).toEqual(bytes("changed"));
});

test("pruning nested empty directories preserves shallower retained authority", async () => {
  const { fs, lower, parent, stage } = await fixture();
  await stage.cleanup!.remove();
  const created = await fs.mkdir!(parent.ino, bytes("created"), 0o700);
  const nested = await fs.mkdir!(created.ino, bytes("nested"), 0o700);
  await fs.rmdir!(created.ino, bytes("nested"), { expected: nested.attr.revision! });
  await fs.rmdir!(parent.ino, bytes("created"), { expected: (await fs.getattr(created.ino)).revision! });
  await expect(statFusePath(fs, "/work/created")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(lower, "/work/file")).toEqual(bytes("original"));
});

test("conditional revision receipts survive ordinary attribute snapshots", async () => {
  const { fs, lower, parent, destination, stage } = await fixture();
  await stage.cleanup!.remove();
  const expected = Object.freeze({ ...destination.attr });
  const written = await fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("changed")), { expected: expected.revision! });
  await fs.unlink!(parent.ino, bytes("file"), { expected: Object.freeze({ ...written.attr }).revision! });
  await expect(statFusePath(fs, "/work/file")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(lower, "/work/file")).toEqual(bytes("original"));
});

for (const layer of ["upper", "lower"] as const) {
  test(`publication rejects ${layer} ancestor replacement and retains cleanup`, async () => {
    const data = await fixture(), { fs, parent, stage } = data;
    await renameFusePath(data[layer], "/work", "/old-work");
    await mkdirFusePath(data[layer], "/work");
    await expect(fs.publish!(parent.ino, bytes("new"), toByteSource(bytes("new")), { expected: null, ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(fs.mkdir!(parent.ino, bytes("late"), 0o700, { ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
    await stage.cleanup!.remove();
    expect(await readFuseDirectory(data.upper, layer === "upper" ? "/old-work" : "/work")).toEqual([]);
  });
}

test("foreign cleanup and inode authority cannot be used by a different view", async () => {
  const { fs, upper, stage } = await fixture();
  await expect(upper.checkTreeCleanup!(stage.cleanup!, stage.ino)).rejects.toMatchObject({ code: "EBADF" });
  await expect(fs.publish!(upper.root, bytes("foreign"), toByteSource(bytes("new")), { expected: null })).rejects.toMatchObject({ code: "EBADF" });
});

test("conditional directory metadata and creation preserve lower metadata", async () => {
  const { fs, lower, parent, stage } = await fixture();
  await stage.cleanup!.remove();
  const before = await statFusePath(lower, "/work");
  const current = await fs.getattr(parent.ino);
  const directory = await fs.setattr!(parent.ino, { mode: 0o750 }, undefined, { expected: current.revision! });
  expect(directory.mode! & 0o777).toBe(0o750);
  expect((await statFusePath(lower, "/work")).mode).toBe(before.mode);
  const created = await fs.mkdir!(parent.ino, bytes("new"), 0o700, { expected: null });
  expect(created.attr.mode! & 0o777).toBe(0o700);
  await expect(fs.mkdir!(parent.ino, bytes("new"), 0o700, { expected: null })).rejects.toMatchObject({ code: "EEXIST" });
});

test("rooted creation clamps parent traversal and guards replaced ancestors", async () => {
  const { fs, lower, parent } = await fixture();
  const view = rootFuseFileSystem(fs, parent);
  await mkdirFusePath(view, "../inside");
  expect((await statFusePath(fs, "/work/inside")).type).toBe("directory");
  await expect(statFusePath(fs, "/inside")).rejects.toMatchObject({ code: "ENOENT" });
  await renameFusePath(lower, "/work", "/old"); await mkdirFusePath(lower, "/work");
  await expect(fs.mkdir!(parent.ino, bytes("new"), 0o700, { ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
});

test("closed cleanup does not prevent conditional ordinary removal", async () => {
  const { fs, stage, parent } = await fixture();
  await stage.cleanup!.close();
  const file = await fs.lookup(stage.ino, bytes("file"));
  await fs.unlink!(stage.ino, bytes("file"), { expected: file.attr.revision! });
  await fs.rmdir!(parent.ino, bytes(".patch"), { expected: (await fs.getattr(stage.ino)).revision! });
  await expect(statFusePath(fs, "/work/.patch")).rejects.toMatchObject({ code: "ENOENT" });
});

test("retained staged writers publish finished bytes and reject writes after release", async () => {
  const { fs, parent, stage } = await fixture();
  const file = await fs.create!(stage.ino, bytes("stream"), { flag: "wx", access: "write", ownCleanup: true });
  const chunk = bytes("first");
  await fs.write!(file.ino, file.fh, 0n, chunk); chunk.fill(0);
  await fs.write!(file.ino, file.fh, 5n, bytes("second"));
  expect((await fs.getattr(file.ino, file.fh)).size).toBe(11n);
  await fs.release(file.ino, file.fh);
  await file.cleanup!.close();
  await expect(fs.write!(file.ino, file.fh, 11n, bytes("late"))).rejects.toMatchObject({ code: "EBADF" });
  await fs.publish!(parent.ino, bytes("out"), readFuseFileStream(fs, "/work/.patch/stream"), { expected: null, ancestors: parent.ancestors });
  expect(await readFuseFile(fs, "/work/out")).toEqual(bytes("firstsecond"));
  await stage.cleanup!.remove();
});

test("staged writes preserve cancellation and publication guards lower ancestry", async () => {
  const { fs, lower, parent, stage } = await fixture();
  const file = await fs.create!(stage.ino, bytes("stream"), { flag: "wx", access: "write", ownCleanup: true });
  const reason = new Error("cancelled");
  await expect(fs.write!(file.ino, file.fh, 0n, bytes("cancelled"), { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect((await fs.getattr(file.ino, file.fh)).size).toBe(0n);
  await renameFusePath(lower, "/work", "/old"); await mkdirFusePath(lower, "/work");
  await expect(fs.publish!(parent.ino, bytes("out"), toByteSource(bytes("foreign")), { expected: null, ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
  await fs.release(file.ino, file.fh);
  await file.cleanup!.close();
  await stage.cleanup!.remove();
});

test("removing backend publication support refuses before consuming input", async () => {
  const { fs, upper, parent, destination } = await fixture();
  upper.publish = undefined;
  let consumed = false;
  await expect(fs.publish!(parent.ino, bytes("file"), (async function* () { consumed = true; yield bytes("new"); })(), { expected: destination.attr.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(consumed).toBe(false);
  expect(await readFuseFile(fs, "/work/file")).toEqual(bytes("original"));
});

test.each(["file", "symlink"] as const)("unsupported %s publication leaves lower-only parents untouched", async kind => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/work/nested", { recursive: true });
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  const parent = await resolveFusePath(fs, "/work/nested");
  let consumed = false;
  if (kind === "file") upper.publish = undefined;
  else upper.publishSymlink = undefined;
  const operation = kind === "file"
    ? fs.publish!(parent.ino, bytes("new"), (async function* () { consumed = true; yield bytes("new"); })(), { expected: null })
    : fs.publishSymlink!(parent.ino, bytes("new"), bytes("target"), { expected: null });
  await expect(operation).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(consumed).toBe(false);
  expect(await readFuseDirectory(upper, "/")).toEqual([]);
  expect(await readFuseDirectory(lower, "/work/nested")).toEqual([]);
});
