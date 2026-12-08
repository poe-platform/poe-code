import { expect, it, vi } from "vitest";
import { createMemoryFileSystem, FsError } from "@poe-code/safe-fs/core";
import { readBinary } from "./bytes.js";

it("reads PPTX inputs through the shared filesystem contract", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/deck", Uint8Array.of(1, 2, 3));
  expect(await readBinary({ path: "/deck", fs: fs.fuse! })).toEqual(Uint8Array.of(1, 2, 3));
});

it("passes cancellation to native reads and enforces byte admission", async () => {
  const volume = createMemoryFileSystem();
  await volume.writeFile("/deck", Uint8Array.of(1, 2, 3));
  const fs = volume.fuse!;
  const controller = new AbortController();
  const read = vi.spyOn(fs, "read");
  expect(await readBinary({ fs, path: "/deck" }, { signal: controller.signal }, { maxBytes: 3 }))
    .toEqual(Uint8Array.of(1, 2, 3));
  expect(read).toHaveBeenCalledWith(expect.anything(), expect.anything(), 0n, expect.any(Number), { signal: controller.signal });
  await expect(readBinary({ fs, path: "/deck" }, {}, { maxBytes: 2 })).rejects.toMatchObject({ code: "resource-limit" });
});

it.each([false, true])("reports unsupported native reads after emitted=%s and releases the handle", async emitted => {
  const volume = createMemoryFileSystem();
  await volume.writeFile("/deck", Uint8Array.of(1, 2));
  const fs = volume.fuse!;
  vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, offset) => {
    if (emitted && offset === 0n) return Uint8Array.of(1);
    throw new FsError("ENOTSUP");
  });
  const release = vi.spyOn(fs, "release");
  await expect(readBinary({ fs, path: "/deck" })).rejects.toMatchObject({ code: "io-failure" });
  expect(release).toHaveBeenCalledOnce();
});

it("keeps missing files and filesystem byte limits typed without exposing paths", async () => {
  const volume = createMemoryFileSystem();
  const fs = volume.fuse!;
  await expect(readBinary({ fs, path: "/private/missing" })).rejects.toMatchObject({
    name: "PackageNotFoundError", code: "io-failure"
  });
  await volume.writeFile("/large", new Uint8Array());
  vi.spyOn(fs, "read").mockRejectedValue(new FsError("EFBIG"));
  await expect(readBinary({ fs, path: "/large" })).rejects.toMatchObject({ code: "resource-limit" });
});

it("sanitizes iterator acquisition failures", async () => {
  const source = {
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      throw new Error("private endpoint");
    }
  };
  await expect(readBinary(source)).rejects.toMatchObject({
    code: "io-failure",
    message: "Byte input failed."
  });
});

it("accepts shared asynchronous byte streams and snapshots reused chunks", async () => {
  const bytes = Uint8Array.of(1, 2);
  const source = (async function* () {
    yield bytes;
    bytes.fill(3);
    yield bytes;
  })();
  expect(await readBinary(source)).toEqual(Uint8Array.of(1, 2, 3, 3));
});
