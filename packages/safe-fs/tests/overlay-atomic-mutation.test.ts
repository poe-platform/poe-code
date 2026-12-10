import { expect, test, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { toByteSource } from "../src/contracts/io.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, readlinkFusePath, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { rootFuseFileSystem } from "../src/fs/fuse-rooted.js";
const bytes = (value: string) => new TextEncoder().encode(value);
function fixture(maxBufferBytes = Infinity) {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper, maxBufferBytes });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, lower, upper };
}

test("upper-file metadata changes preserve identity after copy-up", async () => {
  const { fs, lower } = fixture();
  await writeFuseFile(lower, "/file", bytes("lower"), { mode: 0o640 });
  await writeFuseFile(fs, "/file", bytes("upper"));
  const original = await statFusePath(lower, "/file");
  const before = await fs.lookup(fs.root, bytes("file"));
  await fs.setattr!(before.ino, { mode: 0o600 });
  expect((await fs.getattr(before.ino)).mode).toBe(0o100600);
  await fs.setattr!(before.ino, { atimeNs: 1000000000n, mtimeNs: 2000000000n });
  expect(await fs.getattr(before.ino)).toMatchObject({ atimeNs: 1000000000n, mtimeNs: 2000000000n });
  expect((await fs.lookup(fs.root, bytes("file"))).ino).toBe(before.ino);
  expect(await statFusePath(lower, "/file")).toEqual(original);
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("upper"));
});

for (const layer of ["upper", "lower"] as const) {
  test(`conditional rewrite and removal preserve the ${layer} source contract`, async () => {
    const { fs, upper, lower } = fixture();
    await writeFuseFile(({ upper, lower })[layer], "/file", bytes("before"));
    expect((await fs.getattr(fs.root)).atomicPublication).toBe(true);
    const expected = await fs.lookup(fs.root, bytes("file"));
    const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), { expected: expected.attr.revision! });
    expect(await readFuseFile(fs, "/file")).toEqual(bytes("after"));
    await expect(fs.unlink!(fs.root, bytes("file"), { expected: expected.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    await fs.unlink!(fs.root, bytes("file"), { expected: published.attr.revision! });
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
    if (layer === "lower") expect(await readFuseFile(lower, "/file")).toEqual(bytes("before"));
  });
  test(`no-replace rename handles ${layer} files and destinations`, async () => {
    const { fs, upper, lower } = fixture();
    await writeFuseFile(({ upper, lower })[layer], "/file", bytes("before"));
    await writeFuseFile(lower, "/occupied", bytes("keep"));
    await expect(renameFusePath(fs, "/file", "/occupied", { noReplace: true })).rejects.toMatchObject({ code: "EEXIST" });
    await renameFusePath(fs, "/file", "/moved", { noReplace: true });
    expect(await readFuseFile(fs, "/moved")).toEqual(bytes("before"));
    await expect(statFusePath(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  });
  for (const swap of ["file", "parent"] as const) {
    test(`conditional writes reject stale ${layer} ${swap}`, async () => {
      const { fs, upper, lower } = fixture(), backend = ({ upper, lower })[layer];
      await mkdirFusePath(backend, "/work"); await writeFuseFile(backend, "/work/file", bytes("before"));
      const parent = await resolveFusePath(fs, "/work"), expected = await fs.lookup(parent.ino, bytes("file"));
      if (swap === "parent") { await renameFusePath(backend, "/work", "/old"); await mkdirFusePath(backend, "/work"); }
      await writeFuseFile(backend, "/work/file", bytes("foreign"));
      await expect(fs.publish!(parent.ino, bytes("file"), toByteSource(bytes("after")), { expected: expected.attr.revision!, ancestors: parent.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
      expect(await readFuseFile(backend, "/work/file")).toEqual(bytes("foreign"));
      await parent.forget();
    });
  }
}

test("conditional writes preserve upper identity, creation modes and bounded lower append", async () => {
  const { fs, lower } = fixture(5);
  await writeFuseFile(lower, "/lower", bytes("abc"), { mode: 0o640 });
  const expected = await fs.lookup(fs.root, bytes("lower"));
  const appended = await fs.publish!(fs.root, bytes("lower"), (async function* () {
    yield await readFuseFile(fs, "/lower"); yield bytes("de");
  })(), { expected: expected.attr.revision!, mode: 0o640 });
  expect(appended.attr.mode! & 0o777).toBe(0o640);
  const handle = await openFuseFile(fs, "/lower", { flag: "r" });
  const rewritten = await fs.publish!(fs.root, bytes("lower"), toByteSource(bytes("xyz")), { expected: appended.attr.revision!, preserveIdentity: true });
  expect(rewritten.ino).toBe(appended.ino);
  expect(await fs.read(handle.ino, handle.fh, 0n, 5)).toEqual(bytes("xyz"));
  await handle.release();
  await expect(fs.publish!(fs.root, bytes("lower"), (async function* () { yield bytes("xyz"); yield bytes("abc"); })(), { expected: rewritten.attr.revision! })).rejects.toMatchObject({ code: "EFBIG" });
  expect(await readFuseFile(fs, "/lower")).toEqual(bytes("xyz"));
  expect(await readFuseFile(lower, "/lower")).toEqual(bytes("abc"));
  const created = await fs.publish!(fs.root, bytes("new"), toByteSource(bytes("new")), { expected: null, mode: 0o600 });
  expect(created.attr.mode! & 0o777).toBe(0o600);
  await expect(fs.publish!(fs.root, bytes("new"), toByteSource(bytes("oops")), { expected: null })).rejects.toMatchObject({ code: "EEXIST" });
});

test("confined publication enforces retained roots and buffer limits", async () => {
  const { fs, lower } = fixture(3);
  await mkdirFusePath(lower, "/work"); await writeFuseFile(lower, "/work/file", bytes("abc"));
  const root = await resolveFusePath(fs, "/work"), expected = await fs.lookup(root.ino, bytes("file"));
  const view = rootFuseFileSystem(fs, root);
  await expect(view.publish!(view.root, bytes("file"), toByteSource(bytes("abcd")), { expected: expected.attr.revision! })).rejects.toMatchObject({ code: "EFBIG" });
  await writeFuseFile(view, "../outside", bytes("x"));
  expect(await readFuseFile(fs, "/work/outside")).toEqual(bytes("x"));
  await expect(statFusePath(fs, "/outside")).rejects.toMatchObject({ code: "ENOENT" });
  await renameFusePath(lower, "/work", "/old"); await mkdirFusePath(lower, "/work");
  await expect(view.publish!(view.root, bytes("file"), toByteSource(bytes("x")), { expected: expected.attr.revision!, ancestors: root.ancestors })).rejects.toMatchObject({ code: "EAGAIN" });
  await root.forget();
});

test("cancellation refuses conditional mutations before consuming their source", async () => {
  const { fs, lower } = fixture(); await writeFuseFile(lower, "/file", bytes("before"));
  const expected = (await fs.lookup(fs.root, bytes("file"))).attr.revision!;
  const reason = new Error("cancelled"), signal = AbortSignal.abort(reason);
  const source = { [Symbol.asyncIterator]: vi.fn(() => { throw new Error("consumed"); }) };
  await expect(fs.publish!(fs.root, bytes("file"), source, { expected, signal })).rejects.toBe(reason);
  await expect(fs.unlink!(fs.root, bytes("file"), { expected, signal })).rejects.toBe(reason);
  expect(source[Symbol.asyncIterator]).not.toHaveBeenCalled();
  expect(await readFuseFile(lower, "/file")).toEqual(bytes("before"));
});

test("unknown backends cannot gain composed conditional mutation authority", async () => {
  const { lower, upper } = fixture(); await writeFuseFile(lower, "/file", bytes("before"));
  const fs = createOverlayFuseFileSystem({ upper, lower: { ...lower } }); onTestFinished(() => fs.destroy());
  expect((await fs.getattr(fs.root)).atomicPublication).toBe(false);
  const expected = (await fs.lookup(fs.root, bytes("file"))).attr.revision!;
  await expect(fs.publish!(fs.root, bytes("file"), toByteSource(bytes("x")), { expected })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(await readFuseFile(lower, "/file")).toEqual(bytes("before"));
});

test("concurrent no-replace publishers leave one winner and retain the loser", async () => {
  const { fs, lower } = fixture(); await writeFuseFile(lower, "/one", bytes("one")); await writeFuseFile(lower, "/two", bytes("two"));
  const outcomes = await Promise.allSettled([renameFusePath(fs, "/one", "/winner", { noReplace: true }), renameFusePath(fs, "/two", "/winner", { noReplace: true })]);
  expect(outcomes.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(await readFuseFile(fs, "/winner")).toEqual(bytes("one")); expect(await readFuseFile(fs, "/two")).toEqual(bytes("two"));
});

for (const kind of ["same path", "directory", "symlink"] as const) {
  test(`no-replace rename preserves a ${kind} destination`, async () => {
    const { fs, lower } = fixture(); await writeFuseFile(lower, "/source", bytes("source"));
    const destination = kind === "same path" ? "/source" : "/destination";
    if (kind === "directory") await mkdirFusePath(lower, destination);
    if (kind === "symlink") await symlinkFusePath(lower, "/missing", destination);
    await expect(renameFusePath(fs, "/source", destination, { noReplace: true })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFuseFile(fs, "/source")).toEqual(bytes("source"));
  });
}

test("rename refuses lower changes after materializing its source", async () => {
  const { fs, upper, lower } = fixture(); await writeFuseFile(lower, "/source", bytes("before"));
  const publish = upper.publish!.bind(upper);
  vi.spyOn(upper, "publish").mockImplementation(async (...args) => {
    const result = await publish(...args); await writeFuseFile(lower, "/source", bytes("foreign")); return result;
  });
  await expect(renameFusePath(fs, "/source", "/destination", { noReplace: true })).rejects.toMatchObject({ code: "EAGAIN" });
  expect(await readFuseFile(lower, "/source")).toEqual(bytes("foreign"));
  expect(await readFuseFile(fs, "/source")).toEqual(bytes("foreign"));
  await expect(statFusePath(fs, "/destination")).rejects.toMatchObject({ code: "ENOENT" });
});

test("publication snapshots options before producer callbacks can change them", async () => {
  const { fs } = fixture(); const options = { expected: null, mode: 0o600 };
  const source = (async function* () { options.mode = 0o777; yield bytes("safe"); })();
  const result = await fs.publish!(fs.root, bytes("file"), source, options);
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("safe")); expect(result.attr.mode! & 0o777).toBe(0o600);
});

for (const race of ["file", "child", "symlink", "destination"] as const) {
  test(`rename rejects a lower ${race} change inside the upper commit callback`, async () => {
    const { fs, upper, lower } = fixture();
    if (race === "child") { await mkdirFusePath(lower, "/source"); await writeFuseFile(lower, "/source/child", bytes("before")); }
    else if (race === "symlink") {
      await writeFuseFile(lower, "/before", bytes("target"));
      await symlinkFusePath(lower, "before", "/source");
    }
    else await writeFuseFile(lower, "/source", bytes("before"));
    const rename = upper.rename!.bind(upper);
    const commit = vi.spyOn(upper, "rename").mockImplementation(async (...args) => {
      if (race === "symlink") {
        const prior = await lower.lookup(lower.root, bytes("source"));
        await lower.publishSymlink!(lower.root, bytes("source"), bytes("foreign"), { expected: prior.attr.revision! });
        await lower.forget(prior.ino, 1);
      } else await writeFuseFile(lower, race === "child" ? "/source/child" : race === "destination" ? "/destination" : "/source", bytes("foreign"));
      return rename(...args);
    });
    await expect(renameFusePath(fs, "/source", "/destination", { noReplace: true })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(commit).toHaveBeenCalledOnce();
    if (race === "symlink") expect(await readlinkFusePath(fs, "/source")).toBe("foreign");
    else expect(await readFuseFile(fs, race === "child" ? "/source/child" : race === "destination" ? "/destination" : "/source")).toEqual(bytes("foreign"));
    if (race !== "destination") await expect(statFusePath(fs, "/destination", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    expect(await upper.lookup(upper.root, bytes("source")).catch(error => error.code)).toBe("ENOENT");
  });
}

test("rename refuses lower inspection without an atomic upper commit before copy-up", async () => {
  const { lower, upper } = fixture(); await writeFuseFile(lower, "/source", bytes("before"));
  const fs = createOverlayFuseFileSystem({ lower, upper: { ...upper } }); onTestFinished(() => fs.destroy());
  await expect(renameFusePath(fs, "/source", "/destination")).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(statFusePath(upper, "/source")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(fs, "/source")).toEqual(bytes("before"));
});

test("failed directory rename preserves foreign children created under its copied upper directory", async () => {
  const { fs, lower, upper } = fixture();
  await mkdirFusePath(lower, "/source"); await writeFuseFile(lower, "/source/child", bytes("before"));
  const rename = upper.rename!.bind(upper);
  vi.spyOn(upper, "rename").mockImplementation(async (...args) => {
    await writeFuseFile(upper, "/source/foreign", bytes("keep"));
    await writeFuseFile(lower, "/source/child", bytes("changed"));
    return rename(...args);
  });
  await expect(renameFusePath(fs, "/source", "/destination")).rejects.toMatchObject({ code: "EAGAIN" });
  expect(await readFuseFile(upper, "/source/foreign")).toEqual(bytes("keep"));
  expect(await readFuseFile(fs, "/source/child")).toEqual(bytes("changed"));
  await expect(statFusePath(fs, "/destination")).rejects.toMatchObject({ code: "ENOENT" });
});


test.each([false, true])("ordinary lower-only rmdir whiteouts an external directory, late child=%s", async lateChild => {
  const { fs: otherView, lower, upper } = fixture();
  await mkdirFusePath(lower, "/empty");
  const removeLower = vi.spyOn(lower, "rmdir");
  const removeUpper = vi.spyOn(upper, "rmdir");
  const externalLower = { ...lower };
  const fs = createOverlayFuseFileSystem({ upper, lower: externalLower });
  onTestFinished(() => fs.destroy());
  if (lateChild) {
    const releasedir = externalLower.releasedir.bind(externalLower);
    vi.spyOn(externalLower, "releasedir").mockImplementationOnce(async (...args) => {
      await releasedir(...args);
      await writeFuseFile(lower, "/empty/later", bytes("keep"));
    });
  }
  await fs.rmdir!(fs.root, bytes("empty"));
  expect(removeLower).not.toHaveBeenCalled();
  expect(removeUpper).not.toHaveBeenCalled();
  await expect(statFusePath(fs, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
  expect((await statFusePath(otherView, "/empty")).type).toBe("directory");
  if (!lateChild) await writeFuseFile(lower, "/empty/later", bytes("keep"));
  await expect(statFusePath(fs, "/empty/later")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFuseFile(lower, "/empty/later")).toEqual(bytes("keep"));
  await expect(statFusePath(upper, "/empty")).rejects.toMatchObject({ code: "ENOENT" });
});

test("ordinary lower-only rmdir rejects an external directory with existing children", async () => {
  const { lower, upper } = fixture();
  await mkdirFusePath(lower, "/directory");
  await writeFuseFile(lower, "/directory/child", bytes("keep"));
  const fs = createOverlayFuseFileSystem({ upper, lower: { ...lower } });
  onTestFinished(() => fs.destroy());
  await expect(fs.rmdir!(fs.root, bytes("directory"))).rejects.toMatchObject({ code: "ENOTEMPTY" });
  expect(await readFuseFile(fs, "/directory/child")).toEqual(bytes("keep"));
});

test.each(["conditional", "merged"] as const)("rmdir still refuses %s external-lower removal without atomic inspection", async kind => {
  const { lower, upper } = fixture();
  await mkdirFusePath(lower, "/empty");
  if (kind === "merged") await mkdirFusePath(upper, "/empty");
  const fs = createOverlayFuseFileSystem({ upper, lower: { ...lower } });
  onTestFinished(() => fs.destroy());
  const entry = await fs.lookup(fs.root, bytes("empty"));
  try {
    await expect(fs.rmdir!(fs.root, bytes("empty"), kind === "conditional" ? { expected: entry.attr.revision! } : {}))
      .rejects.toMatchObject({ code: "ENOTSUP" });
    expect((await statFusePath(fs, "/empty")).type).toBe("directory");
    expect((await statFusePath(lower, "/empty")).type).toBe("directory");
    if (kind === "merged") expect((await statFusePath(upper, "/empty")).type).toBe("directory");
  } finally { await fs.forget(entry.ino, 1); }
});
