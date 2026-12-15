import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, onTestFinished, vi } from "vitest";
import { withImageSource } from "./image-source.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = Uint8Array.from({ length: 16384 }, (_, i) => i % 251);
  await writeFuseFile(fs, "/image", bytes);
  const read = vi.spyOn(fs, "read"), release = vi.spyOn(fs, "release");
  return { fs, bytes, read, release };
}

it("coalesces overlapping probes and tiny reads in one bounded source window", async () => {
  const { fs, bytes, read, release } = await fixture();
  await withImageSource("/image", fs, new AbortController().signal, async source => {
    for (const [position, length] of [[0, 19], [0, 138], [0, 16], [8, 8], [16, 13], [4094, 8], [4102, 4], [12000, 8], [0, 8]]) {
      expect(await source.read(position!, length!)).toEqual(bytes.slice(position, position! + length!));
    }
  });
  expect(read).toHaveBeenCalledTimes(4);
  expect(read.mock.calls.every(call => call[3] <= 4096)).toBe(true);
  expect(release).toHaveBeenCalledOnce();
});

it("does not reuse windows across verified source operations", async () => {
  const { fs, read } = await fixture();
  for (let i = 0; i < 2; i++) await withImageSource("/image", fs, new AbortController().signal, source => source.read(0, 19));
  expect(read).toHaveBeenCalledTimes(2);
});

it("checks cancellation on a cache hit and releases the source", async () => {
  const { fs, read, release } = await fixture(), controller = new AbortController(), reason = new Error("cancelled cached read");
  await expect(withImageSource("/image", fs, controller.signal, async source => {
    await source.read(0, 19);
    controller.abort(reason);
    return source.read(0, 8);
  })).rejects.toBe(reason);
  expect(read).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it("rejects same-size mutation even when subsequent reads hit the window", async () => {
  const { fs, read, release } = await fixture();
  const writer = await openFuseFile(fs, "/image", { flag: "r", access: "write", writeOperation: "write" });
  onTestFinished(() => writer.release());
  await expect(withImageSource("/image", fs, new AbortController().signal, async source => {
    await source.read(0, 19);
    await fs.write!(writer.ino, writer.fh, 0n, Uint8Array.of(42));
    return source.read(0, 8);
  })).rejects.toMatchObject({ code: "EAGAIN" });
  expect(read).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});
