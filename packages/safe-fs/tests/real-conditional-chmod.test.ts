import { expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";
import { linkFusePath, mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import type { NativeRealBinding } from "../src/native/loader.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const bytes = (text: string) => new TextEncoder().encode(text);

it("changes mode on the retained native inode after unlink and name reuse", async () => {
  const original = nativeRealStat({ ino: 2n, mode: 0o100000 });
  const replacement = nativeRealStat({ ino: 3n, mode: 0o100640 });
  const binding = {
    ...nativeRealBinding(),
    realUnlink: vi.fn<NativeRealBinding["realUnlink"]>(async () => ({ errno: 0 })),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async () => ({ errno: 0, stat: { ...original, mode: 0o100600 } })),
  };
  binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 11, stat: original })
    .mockResolvedValueOnce({ errno: 0, fd: 12, stat: replacement });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("file"));
    expect(binding.realUnlink).toHaveBeenCalledExactlyOnceWith(10, bytes("file"), 0);
    const current = await fs.lookup(fs.root, bytes("file"));
    expect(current.ino).not.toBe(file.ino);
    expect((await fs.setattr!(file.ino, { mode: 0o600 })).mode).toBe(0o100600);
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(11, { mode: 0o600 });
    await fs.forget(file.ino, 1);
    await fs.forget(current.ino, 1);
    expect(binding.realClose.mock.calls).toEqual([[11], [12]]);
  } finally { await fs.destroy(); }
});

it("changes the native root mode and refuses guards before calling the binding", async () => {
  const binding = {
    ...nativeRealBinding(),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async () => ({ errno: 0, stat: nativeRealStat({ mode: 0o040750 }) })),
  };
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const root = await fs.getattr(fs.root);
    await expect(fs.setattr!(fs.root, { mode: 0o700 }, undefined, { expected: root.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
    const guard = vi.fn();
    const controls = { [fuseCommitGuard]: guard, ancestors: [] };
    await expect(fs.setattr!(fs.root, { mode: 0o700 }, undefined, controls)).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(guard).not.toHaveBeenCalled();
    expect(binding.realSetattr).not.toHaveBeenCalled();
    expect((await fs.setattr!(fs.root, { mode: 0o750 })).mode).toBe(0o040750);
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(10, { mode: 0o750 });
  } finally { await fs.destroy(); }
});

it.each(["/", "/mounted"])("restores mode 000 with a revision through mount %s", async mount => {
  const root = createMemoryFuseFileSystem();
  const backing = createMemoryFuseFileSystem();
  const fs = createMountFuseFileSystem([
    ...(mount === "/" ? [] : [{ path: "/", core: root, readOnly: false }]),
    { path: mount, core: backing, readOnly: false },
  ]);
  try {
    await writeFuseFile(backing, "/file", bytes("original"), { mode: 0o600 });
    const path = mount === "/" ? "/file" : "/mounted/file";
    const file = await resolveFusePath(fs, path);
    try {
      await fs.setattr!(file.ino, { mode: 0 });
      const locked = await fs.getattr(file.ino);
      expect(locked.mode! & 0o777).toBe(0);
      await fs.setattr!(file.ino, { mode: 0o600 }, undefined, { expected: locked.revision!, ancestors: file.ancestors });
      await expect(fs.setattr!(file.ino, { mode: 0o777 }, undefined, { expected: file.attr.revision!, ancestors: file.ancestors }))
        .rejects.toMatchObject({ code: "EAGAIN" });
      expect((await statFusePath(backing, "/file")).mode! & 0o777).toBe(0o600);
      expect(await readFuseFile(backing, "/file")).toEqual(bytes("original"));
    } finally { await file.forget(); }
  } finally { await fs.destroy(); await backing.destroy(); await root.destroy(); }
});

it.each(["file", "parent"])("rejects a replaced %s with a current retained inode revision", async replaced => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/file", bytes("original"), { mode: 0o640 });
    const file = await resolveFusePath(fs, "/dir/file");
    try {
      if (replaced === "parent") {
        await renameFusePath(fs, "/dir", "/original");
        await mkdirFusePath(fs, "/dir");
        await linkFusePath(fs, "/original/file", "/dir/file");
      } else {
        await renameFusePath(fs, "/dir/file", "/original");
        await writeFuseFile(fs, "/dir/file", bytes("replacement"), { mode: 0o644 });
      }
      const current = await fs.getattr(file.ino);
      await expect(fs.setattr!(file.ino, { mode: 0o700 }, undefined, {
        expected: current.revision!, ancestors: file.ancestors,
      })).rejects.toMatchObject({ code: "EAGAIN" });
      expect((await fs.getattr(file.ino)).mode! & 0o777).toBe(0o640);
      expect((await statFusePath(fs, "/dir/file")).mode! & 0o777).toBe(replaced === "parent" ? 0o640 : 0o644);
    } finally { await file.forget(); }
  } finally { await fs.destroy(); }
});

it.each([false, 0, "", null])("preserves commit-time cancellation reason %s and mode", async reason => {
  const fs = createMemoryFuseFileSystem();
  try {
    const root = await fs.getattr(fs.root);
    const controller = new AbortController();
    const controls = { expected: root.revision!, signal: controller.signal, [fuseCommitGuard]() {
      controller.abort(reason);
      controls.signal = new AbortController().signal;
    } };
    await expect(fs.setattr!(fs.root, { mode: 0o700 }, undefined, controls)).rejects.toBe(reason);
    expect((await fs.getattr(fs.root)).mode).toBe(root.mode);
  } finally { await fs.destroy(); }
});
