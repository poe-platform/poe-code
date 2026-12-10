import { constants } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import type { NativeRealBinding } from "../src/native/loader.js";


vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

const opened: FuseFileSystem[] = [];

const source = new TextEncoder().encode("source");

const destination = new TextEncoder().encode("destination");

afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });


async function fixture() {
  const binding = {
    ...nativeRealBinding(),
    realRename: vi.fn<NativeRealBinding["realRename"]>(async () => ({ errno: 0 })),
    realUnlink: vi.fn<NativeRealBinding["realUnlink"]>(async () => ({ errno: 0 })),
  };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat: nativeRealStat({ ino: 2n }) });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/root");
  opened.push(fs);
  const { ino: target } = await fs.lookup(fs.root, new TextEncoder().encode("directory"));
  return { fs, target, binding };
}


it.each([undefined, false, true])("passes retained parents and native no-replace flag %s", async noReplace => {
  const { fs, target, binding } = await fixture();
  const options = noReplace === undefined ? {} : { noReplace };
  await fs.rename!(fs.root, source, target, destination, options);
  expect(binding.realRename).toHaveBeenCalledExactlyOnceWith(10, source, 11, destination, noReplace ? 1 : 0);
  expect(binding.realUnlink).not.toHaveBeenCalled();
  expect(binding.realLookup).toHaveBeenCalledOnce();
});


it("preserves byte names without decoding them to host paths", async () => {
  const { fs, target, binding } = await fixture();
  const from = Uint8Array.of(255, 97), to = Uint8Array.of(254, 98);
  await fs.rename!(fs.root, from, target, to, { noReplace: true });
  expect(binding.realRename).toHaveBeenCalledExactlyOnceWith(10, from, 11, to, 1);
});


it.each(["EEXIST", "EXDEV", "ENOTSUP"] as const)("propagates native errno %s without retrying or unlinking", async code => {
  const { fs, target, binding } = await fixture();
  binding.realRename.mockResolvedValue({ errno: constants.errno[code] });
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: true })).rejects.toMatchObject({ code });
  expect(binding.realRename).toHaveBeenCalledExactlyOnceWith(10, source, 11, destination, 1);
  expect(binding.realUnlink).not.toHaveBeenCalled();
  expect(binding.realOpen).not.toHaveBeenCalled();
});


it.each(["", ".", "..", "parent/name", "bad\0name"])("rejects invalid names before native rename: %s", async name => {
  const { fs, target, binding } = await fixture();
  const invalid = new TextEncoder().encode(name);
  await expect(fs.rename!(fs.root, invalid, target, destination, { noReplace: true })).rejects.toMatchObject({ code: "EINVAL" });
  await expect(fs.rename!(fs.root, source, target, invalid, { noReplace: true })).rejects.toMatchObject({ code: "EINVAL" });
  expect(binding.realRename).not.toHaveBeenCalled();
});


it.each([0, 1, "true", null])("rejects invalid no-replace options: %s", async noReplace => {
  const { fs, target, binding } = await fixture();
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: noReplace as never })).rejects.toMatchObject({ code: "EINVAL" });
  expect(binding.realRename).not.toHaveBeenCalled();
});


it.each([false, null, 0, "", NaN])("preserves cancellation before native rename: %s", async reason => {
  const { fs, target, binding } = await fixture();
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: true, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(binding.realRename).not.toHaveBeenCalled();
});


it("keeps a successful rename when cancellation follows the native commit", async () => {
  const { fs, target, binding } = await fixture();
  const controller = new AbortController();
  binding.realRename.mockImplementation(async () => { controller.abort(false); return { errno: 0 }; });
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: true, signal: controller.signal })).resolves.toBeUndefined();
  expect(binding.realRename).toHaveBeenCalledOnce();
  expect(binding.realUnlink).not.toHaveBeenCalled();
});


it("preserves cancellation when the native rename fails", async () => {
  const { fs, target, binding } = await fixture();
  const controller = new AbortController();
  binding.realRename.mockImplementation(async () => { controller.abort(null); return { errno: constants.errno.EEXIST }; });
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: true, signal: controller.signal })).rejects.toBe(null);
  expect(binding.realRename).toHaveBeenCalledOnce();
});


it("refuses a retired destination inode before native rename", async () => {
  const { fs, target, binding } = await fixture();
  await fs.forget(target, 1);
  await expect(fs.rename!(fs.root, source, target, destination, { noReplace: true })).rejects.toMatchObject({ code: "EBADF" });
  expect(binding.realRename).not.toHaveBeenCalled();
});
