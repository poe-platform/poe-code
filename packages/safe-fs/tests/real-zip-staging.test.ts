import { constants } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { fuseCommitGuard } from "../src/fs/fuse-atomic.js";
import type { NativeRealBinding } from "../src/native/loader.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture(platform: "linux" | "darwin" = "linux") {
  // The fake binding models Linux anonymous inodes, independent of the test host.
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform });
  onTestFinished(() => { Object.defineProperty(process, "platform", originalPlatform); });
  const root = nativeRealStat();
  const file = { ...nativeRealStat({ ino: 2n, mode: 0o100600, nlink: 0n }) };
  const binding = {
    ...nativeRealBinding(),
    realCreateAnonymous: vi.fn<NativeRealBinding["realCreateAnonymous"]>(async () => ({ errno: 0, fd: 11, stat: file })),
    realRetain: vi.fn<NativeRealBinding["realRetain"]>(async () => ({ errno: 0, fd: 12, stat: file })),
    realLink: vi.fn<NativeRealBinding["realLink"]>(async () => { file.nlink++; return { errno: 0 }; }),
    realWrite: vi.fn<NativeRealBinding["realWrite"]>(async (_fd, _offset, data) => ({ errno: 0, count: data.length })),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async (_fd, attributes) => {
      if (attributes.atimeNs !== undefined) { file.atimeSec = attributes.atimeNs / 1_000_000_000n; file.atimeNsec = Number(attributes.atimeNs % 1_000_000_000n); }
      if (attributes.mtimeNs !== undefined) { file.mtimeSec = attributes.mtimeNs / 1_000_000_000n; file.mtimeNsec = Number(attributes.mtimeNs % 1_000_000_000n); }
      return { errno: 0, stat: file };
    }),
    realSymlink: vi.fn<NativeRealBinding["realSymlink"]>(async (_parent, _name, target) => ({ errno: 0, fd: 12, stat: file, bytes: target })),
    realUnlink: vi.fn<NativeRealBinding["realUnlink"]>(async () => ({ errno: 0 })),
  };
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? root : file }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  onTestFinished(() => fs.destroy());
  return { fs, binding, file };
}

// Native staging has retained, anonymous inode authority. It does not promise
// comparison-and-swap replacement of an existing directory entry.
for (const target of ["../input", "../missing"]) it(`native symlink timestamps do not follow ${target}`, async () => {
  const { fs, binding, file } = await fixture();
  file.mode = 0o120777;
  const link = await fs.symlink!(fs.root, bytes("entry"), bytes(target));
  const attributes = { atimeNs: 1699000002000000000n, mtimeNs: 1699000003000000000n };
  expect(await fs.setattr!(link.ino, attributes)).toMatchObject(attributes);
  expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(12, attributes);
  expect(binding.realLookup).not.toHaveBeenCalled();
  expect(binding.realOpen).not.toHaveBeenCalled();
  expect(await fs.readlink(link.ino)).toEqual(bytes(target));
  await fs.forget(link.ino, 1);
});

it("publishes an anonymous inode exclusively and releases only its retained descriptors", async () => {
  const { fs, binding } = await fixture();
  expect((await fs.getattr(fs.root)).anonymousFiles).toBeUndefined();
  const staged = await fs.createAnonymous!(fs.root, 0o600);
  await fs.write!(staged.ino, staged.fh, 0n, bytes("original"));
  expect(binding.realWrite).toHaveBeenCalledExactlyOnceWith(11, 0n, bytes("original"));
  expect(binding.realLookup).not.toHaveBeenCalled();
  const linked = await fs.link!(staged.ino, fs.root, bytes("output"), { expected: null });
  expect(linked.ino).toBe(staged.ino);
  expect(binding.realLink).toHaveBeenCalledExactlyOnceWith(12, 10, bytes("output"));
  binding.realLink.mockResolvedValueOnce({ errno: 17 });
  await expect(fs.link!(staged.ino, fs.root, bytes("output"), { expected: null })).rejects.toMatchObject({ code: "EEXIST" });
  await fs.forget(staged.ino, 2);
  expect(binding.realClose).not.toHaveBeenCalled();
  await fs.release(staged.ino, staged.fh);
  expect(binding.realClose.mock.calls).toEqual([[11], [12]]);
  expect(binding.realUnlink).not.toHaveBeenCalled();
});

it("Darwin disables inode linking and reports unsupported anonymous staging", async () => {
  const { fs, binding } = await fixture("darwin");
  // Darwin's native method exists but refuses anonymous creation.
  binding.realCreateAnonymous.mockResolvedValueOnce({ errno: constants.errno.ENOTSUP });
  expect(fs.link).toBeUndefined();
  expect(fs.publish).toBeUndefined();
  expect(await fs.getattr(fs.root)).toMatchObject({ anonymousFiles: false, atomicPublication: false });
  await expect(fs.createAnonymous!(fs.root, 0o600)).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(binding.realCreateAnonymous).toHaveBeenCalledExactlyOnceWith(10, 0o600);
  expect(binding.realRetain).not.toHaveBeenCalled();
  expect(binding.realLink).not.toHaveBeenCalled();
  expect(binding.realUnlink).not.toHaveBeenCalled();
});

it("does not advertise or emulate native conditional replacement", async () => {
  const { fs, binding } = await fixture();
  const staged = await fs.createAnonymous!(fs.root, 0o600);
  expect(fs.publish).toBeUndefined();
  expect(staged.attr.atomicPublication).toBe(false);
  await expect(fs.link!(staged.ino, fs.root, bytes("output"), { expected: staged.attr.revision! })).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(binding.realLink).not.toHaveBeenCalled();
  await fs.release(staged.ino, staged.fh);
  await fs.forget(staged.ino, 1);
});

for (const wrapper of ["direct", "scope", "device"] as const) {
  for (const condition of ["ancestors", "commitGuard"] as const) {
    it(`refuses unsupported native ${condition} publication through ${wrapper} before effects`, async () => {
      const { fs: backing, binding } = await fixture();
      const fs = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
        : wrapper === "device" ? createDeviceFuseFileSystem(backing) : backing;
      if (fs !== backing) onTestFinished(() => fs.destroy());
      const staged = await fs.createAnonymous!(fs.root, 0o600);
      const options = condition === "ancestors"
        ? { ancestors: [{ parent: fs.root, name: bytes("root"), ino: fs.root }] }
        : { [fuseCommitGuard]: () => {} };
      await expect(fs.link!(staged.ino, fs.root, bytes("output"), options)).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(binding.realLink).not.toHaveBeenCalled();
      const controller = new AbortController(); controller.abort(false);
      await expect(fs.link!(staged.ino, fs.root, bytes("output"), { ...options, signal: controller.signal })).rejects.toBe(false);
      expect(binding.realLink).not.toHaveBeenCalled();
      await fs.release(staged.ino, staged.fh);
      await fs.forget(staged.ino, 1);
    });
  }
}

for (const reason of [false, null, new Error("cancelled")]) it(`refuses anonymous creation before admission with exact cancellation ${String(reason)}`, async () => {
  const { fs, binding } = await fixture();
  const controller = new AbortController(); controller.abort(reason);
  await expect(fs.createAnonymous!(fs.root, 0o600, { signal: controller.signal })).rejects.toBe(reason);
  expect(binding.realCreateAnonymous).not.toHaveBeenCalled();
  expect(binding.realRetain).not.toHaveBeenCalled();
});

it("returns acquired anonymous authority when cancellation arrives during creation", async () => {
  const { fs, binding, file } = await fixture();
  const controller = new AbortController();
  binding.realCreateAnonymous.mockImplementationOnce(async () => { controller.abort(false); return { errno: 0, fd: 11, stat: file }; });
  const staged = await fs.createAnonymous!(fs.root, 0o600, { signal: controller.signal });
  expect(controller.signal.aborted).toBe(true);
  await fs.release(staged.ino, staged.fh);
  await fs.forget(staged.ino, 1);
  expect(binding.realClose.mock.calls).toEqual([[11], [12]]);
  expect(binding.realUnlink).not.toHaveBeenCalled();
});

it("readonly and quota retain publication policy without exposing backing authority", async () => {
  const { fs, binding } = await fixture();
  const readonly = createReadOnlyFuseFileSystem(fs), quota = createQuotaFuseFileSystem(fs, { maxBytes: 100 });
  onTestFinished(async () => { await readonly.destroy(); await quota.destroy(); });
  expect((await readonly.getattr(readonly.root)).atomicPublication).toBe(false);
  expect((await quota.getattr(quota.root)).atomicPublication).toBe(false);
  await expect(readonly.createAnonymous!(readonly.root, 0o600)).rejects.toMatchObject({ code: "EROFS" });
  expect(binding.realCreateAnonymous).not.toHaveBeenCalled();
});
