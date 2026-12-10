import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath, linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

const bytes = Uint8Array.of(1, 2, 3), name = (value: string) => new TextEncoder().encode(value);
const wrappers = ["mount", "quota", "devices", "scope"] as const;
function memory() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  return fs;
}
function wrap(wrapper: typeof wrappers[number], backing: FuseFileSystem) {
  const fs = wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
    : wrapper === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 100 })
    : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
    : scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
  onTestFinished(() => fs.destroy());
  return fs;
}

describe("atomic no-replace rename", () => {
  it.each(["file", "directory", "dangling symlink", "same path", "hardlink"])("preserves an existing %s", async kind => {
    const fs = memory();
    await writeFuseFile(fs, "/source", bytes);
    const destination = kind === "same path" ? "/source" : "/destination";
    if (kind === "file") await writeFuseFile(fs, destination, Uint8Array.of(9));
    if (kind === "directory") await mkdirFusePath(fs, destination);
    if (kind === "dangling symlink") await symlinkFusePath(fs, "/missing", destination);
    if (kind === "hardlink") await linkFusePath(fs, "/source", destination);
    const before = await statFusePath(fs, destination, { followFinal: false });
    await expect(renameFusePath(fs, "/source", destination, { noReplace: true })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await statFusePath(fs, destination, { followFinal: false })).toEqual(before);
    expect(await readFuseFile(fs, "/source")).toEqual(bytes);
  });

  it.each(["file", "directory", "symlink"])("atomically moves a %s to an absent entry", async kind => {
    const fs = memory();
    if (kind === "file") await writeFuseFile(fs, "/source", bytes);
    if (kind === "directory") { await mkdirFusePath(fs, "/source"); await writeFuseFile(fs, "/source/child", bytes); }
    if (kind === "symlink") await symlinkFusePath(fs, "/missing", "/source");
    const before = await fs.lookup(fs.root, name("source"));
    try {
      await renameFusePath(fs, "/source", "/destination", { noReplace: true });
      const after = await fs.lookup(fs.root, name("destination"));
      try { expect(after.ino).toBe(before.ino); }
      finally { await fs.forget(after.ino, 1); }
      await expect(statFusePath(fs, "/source", { followFinal: false })).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await fs.forget(before.ino, 1); }
  });

  it("admits one concurrent publisher without replacing the winner", async () => {
    const fs = memory();
    await writeFuseFile(fs, "/a", Uint8Array.of(1)); await writeFuseFile(fs, "/b", Uint8Array.of(2));
    const outcomes = await Promise.allSettled([renameFusePath(fs, "/a", "/target", { noReplace: true }), renameFusePath(fs, "/b", "/target", { noReplace: true })]);
    expect(outcomes.map(value => value.status)).toEqual(["fulfilled", "rejected"]);
    expect(await readFuseFile(fs, "/target")).toEqual(Uint8Array.of(1));
    expect(await readFuseFile(fs, "/b")).toEqual(Uint8Array.of(2));
  });

  it.each(wrappers)("%s forwards no-replace mode and retains native refusal", async wrapper => {
    const backing = memory();
    await writeFuseFile(backing, "/source", bytes);
    const rename = vi.spyOn(backing, "rename"), fs = wrap(wrapper, backing);
    const options = { noReplace: true, signal: new AbortController().signal };
    await renameFusePath(fs, "/source", "/target", options);
    expect(rename.mock.calls[0]![4]).toMatchObject({ noReplace: true });
    expect(await readFuseFile(backing, "/target")).toEqual(bytes);
    delete backing.rename;
    await expect(renameFusePath(fs, "/target", "/next", options)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(rename).toHaveBeenCalledOnce();
    expect(await readFuseFile(backing, "/target")).toEqual(bytes);
  });

  it.each(wrappers)("%s stops cancellation during parent admission before rename", async wrapper => {
    const backing = memory();
    await mkdirFusePath(backing, "/dir");
    await writeFuseFile(backing, "/dir/source", bytes);
    const controller = new AbortController(), reason = new Error("cancel admission"), lookup = backing.lookup;
    const admission = vi.spyOn(backing, "lookup").mockImplementation(async (...args) => {
      const entry = await lookup(...args);
      controller.abort(reason);
      return entry;
    });
    const fs = wrap(wrapper, backing), rename = vi.spyOn(backing, "rename");
    await expect(renameFusePath(fs, "/dir/source", "/dir/target", { noReplace: true, signal: controller.signal })).rejects.toBe(reason);
    expect(admission).toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    admission.mockRestore();
    expect(await readFuseFile(backing, "/dir/source")).toEqual(bytes);
  });

  it("refuses cross-mount moves before changing the source", async () => {
    const backing = memory(), other = memory();
    await writeFuseFile(backing, "/source", bytes);
    const fs = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }, { path: "/other", core: other, readOnly: false }]);
    try { await expect(renameFusePath(fs, "/source", "/other/target", { noReplace: true })).rejects.toMatchObject({ code: "EXDEV" }); }
    finally { await fs.destroy(); }
    expect(await readFuseFile(backing, "/source")).toEqual(bytes);
  });

  it("device paths refuse no-replace publication without touching the backing source", async () => {
    const backing = memory();
    await writeFuseFile(backing, "/source", bytes);
    const fs = wrap("devices", backing), rename = vi.spyOn(backing, "rename");
    await expect(renameFusePath(fs, "/source", "/dev/null", { noReplace: true })).rejects.toMatchObject({ code: "EBUSY" });
    expect(rename).not.toHaveBeenCalled();
    expect(await readFuseFile(backing, "/source")).toEqual(bytes);
  });

  it("remote providers reject unavailable no-replace operations before transport", async () => {
    const fetch = vi.fn(async () => { throw new Error("unexpected request"); });
    const transport = new MockS3Client({ buckets: ["bucket"] });
    const adapters = [createS3FuseFileSystem({ bucket: "bucket", transport, allowNonAtomicRename: false }),
      createWebDavFuseFileSystem({ baseUrl: "https://example.invalid/dav/", fetch })];
    for (const fs of adapters) {
      try {
        await expect(fs.rename!(fs.root, name("source"), fs.root, name("target"), { noReplace: true })).rejects.toMatchObject({ code: "ENOTSUP" });
        for (const noReplace of [undefined, false, true]) for (const reason of [false, null, 0, "", NaN]) {
          await expect(renameFusePath(fs, "/source", "/target", { signal: AbortSignal.abort(reason), ...(noReplace === undefined ? {} : { noReplace }) })).rejects.toBe(reason);
        }
      } finally { await fs.destroy(); }
    }
    expect(fetch).not.toHaveBeenCalled(); expect(transport.requests).toHaveLength(0);
  });

  it("S3 conditional copy/delete rename preserves every existing no-replace target", async () => {
    const transport = new MockS3Client({ buckets: ["bucket"] });
    const fs = createS3FuseFileSystem({ bucket: "bucket", transport, allowNonAtomicRename: true });
    try {
      await writeFuseFile(fs, "/source", bytes);
      await writeFuseFile(fs, "/target", Uint8Array.of(9));
      for (const target of ["/target", "/source"]) {
        await expect(renameFusePath(fs, "/source", target, { noReplace: true })).rejects.toMatchObject({ code: "EEXIST" });
      }
      expect(await readFuseFile(fs, "/source")).toEqual(bytes);
      expect(await readFuseFile(fs, "/target")).toEqual(Uint8Array.of(9));
      await renameFusePath(fs, "/source", "/new", { noReplace: true });
      expect(await readFuseFile(fs, "/new")).toEqual(bytes);
      await expect(statFusePath(fs, "/source")).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await fs.destroy(); }
  });

  it.each([false, true])("S3 same-path rename requires an existing source, noReplace=%s", async noReplace => {
    const fs = createS3FuseFileSystem({ bucket: "bucket", transport: new MockS3Client({ buckets: ["bucket"] }) });
    try { await expect(renameFusePath(fs, "/missing", "/missing", { noReplace })).rejects.toMatchObject({ code: "ENOENT" }); }
    finally { await fs.destroy(); }
  });

  it("overlay no-replace preserves an existing lower destination and readonly refuses mutation", async () => {
    const lower = memory(), upper = memory();
    await writeFuseFile(lower, "/source", bytes); await writeFuseFile(lower, "/target", Uint8Array.of(9));
    const overlay = createOverlayFuseFileSystem({ upper, lower }), readonly = createReadOnlyFuseFileSystem(lower);
    try {
      await expect(renameFusePath(overlay, "/source", "/target", { noReplace: true })).rejects.toMatchObject({ code: "EEXIST" });
      await expect(renameFusePath(readonly, "/source", "/new", { noReplace: true })).rejects.toMatchObject({ code: "EROFS" });
      expect(await readFuseFile(lower, "/source")).toEqual(bytes);
      expect(await readFuseFile(lower, "/target")).toEqual(Uint8Array.of(9));
    } finally { await overlay.destroy(); await readonly.destroy(); }
  });
});
