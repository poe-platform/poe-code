import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem, FuseInode } from "../src/contracts/fuse.js";
import type { NativeRealBinding } from "../src/native/loader.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

function bindingFixture() {
  return {
    ...nativeRealBinding(),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async () => ({
      errno: 0, stat: nativeRealStat({ ino: 2n, mode: 0o100644, size: 9n }),
    })),
  };
}
let binding: ReturnType<typeof bindingFixture>;
let fs: FuseFileSystem;
let file: FuseInode;

beforeEach(async () => {
  binding = bindingFixture();
  binding.realLookup.mockResolvedValue({
    errno: 0, fd: 11, stat: nativeRealStat({ ino: 2n, mode: 0o100644, size: 9n }),
  });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  fs = await openRealFuseFileSystem("/machine");
  file = (await fs.lookup(fs.root, new TextEncoder().encode("file"))).ino;
});
afterEach(async () => { await fs?.destroy(); vi.restoreAllMocks(); });

describe("native FUSE timestamp precision", () => {
  it.each([
    [1000750000n, 2000500000n],
    [125000n, 750000n],
    [0n, 1000000000n],
    [1788565013695820000n, 1788565013695125000n],
    [-1000750000n, -2000500000n],
    [-125000n, 2000500000n],
    [1000750000n, -2000500000n],
    [-9223372036854775808n, 9223372036854775807n],
  ])("forwards exact %s/%s nanoseconds to the retained inode", async (atimeNs, mtimeNs) => {
    const result = await fs.setattr!(file, { atimeNs, mtimeNs });
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(11, { atimeNs, mtimeNs });
    expect(binding.realOpen).not.toHaveBeenCalled();
    expect(result.size).toBe(9n);
  });

  it("combines native seconds and nanoseconds exactly, including pre-epoch fractions", async () => {
    binding.realGetattr.mockResolvedValue({
      errno: 0, stat: nativeRealStat({
        ino: 2n, mode: 0o100644, size: 9n,
        atimeSec: -1n, atimeNsec: 999875000,
        mtimeSec: 1788565013n, mtimeNsec: 695820001,
        ctimeSec: 0n, ctimeNsec: 1,
      }),
    });
    expect(await fs.getattr(file)).toMatchObject({
      atimeNs: -125000n, mtimeNs: 1788565013695820001n, ctimeNs: 1n, size: 9n,
    });
  });

  it.each([NaN, Infinity, -Infinity, 0, 0.125, "1000", undefined, null, false,
    -9223372036854775809n, 9223372036854775808n])(
    "rejects invalid timestamp %s in either field before native mutation", async invalid => {
      for (const changes of [
        { atimeNs: invalid as unknown as bigint, mtimeNs: 2000500000n },
        { atimeNs: 1000750000n, mtimeNs: invalid as unknown as bigint },
      ]) await expect(fs.setattr!(file, changes)).rejects.toMatchObject({ code: "EINVAL" });
      expect(binding.realSetattr).not.toHaveBeenCalled();
    },
  );

  it.each([-1, 1000000000, 0.5, NaN])("rejects malformed native subsecond metadata %s", async invalid => {
    binding.realGetattr.mockResolvedValue({
      errno: 0, stat: nativeRealStat({ ino: 2n, mode: 0o100644, mtimeNsec: invalid }),
    });
    await expect(fs.getattr(file)).rejects.toMatchObject({ code: "EIO" });
  });

  it.each([[13, "EACCES"], [1, "EPERM"], [30, "EROFS"], [22, "EINVAL"]] as const)(
    "preserves native errno %s as %s", async (errno, code) => {
      binding.realSetattr.mockResolvedValue({ errno });
      await expect(fs.setattr!(file, { atimeNs: 1000750000n, mtimeNs: 2000500000n })).rejects.toMatchObject({ code });
      expect(binding.realSetattr).toHaveBeenCalledOnce();
    },
  );

  it.each([false, null, 0, ""])("preserves cancellation before native admission: %s", async reason => {
    await expect(fs.setattr!(file, { atimeNs: 1000750000n, mtimeNs: 2000500000n }, undefined,
      { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it("preserves cancellation over a failed native setter", async () => {
    const controller = new AbortController();
    binding.realSetattr.mockImplementation(async () => {
      controller.abort(false);
      return { errno: 5 };
    });
    await expect(fs.setattr!(file, { mtimeNs: 2000500000n }, undefined,
      { signal: controller.signal })).rejects.toBe(false);
    expect(binding.realSetattr).toHaveBeenCalledOnce();
  });

  it("returns a settled native timestamp update when cancellation follows its commit", async () => {
    const controller = new AbortController();
    binding.realSetattr.mockImplementation(async () => {
      controller.abort(false);
      return { errno: 0, stat: nativeRealStat({ ino: 2n, mode: 0o100644, mtimeSec: 2n, mtimeNsec: 500000 }) };
    });
    const metadata = await fs.setattr!(file, { mtimeNs: 2000500000n }, undefined, { signal: controller.signal });
    expect(metadata.mtimeNs).toBe(2000500000n);
    expect(binding.realSetattr).toHaveBeenCalledOnce();
  });

  it("refuses a retired inode before reaching the native setter", async () => {
    await fs.forget(file, 1);
    await expect(fs.setattr!(file, { mtimeNs: 1n })).rejects.toMatchObject({ code: "EBADF" });
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });
});
