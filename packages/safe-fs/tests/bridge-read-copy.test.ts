import { Buffer } from "node:buffer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createFsBridge, createMemoryFuseFileSystem, writeFuseFile } from "../src/core.js";
import * as runtime from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

afterEach(() => vi.restoreAllMocks());

it("decodes a large Node read without full-file Buffer copies", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const size = 16 * 1024 * 1024;
  await writeFuseFile(fs, "/file", new Uint8Array(size).fill(97));
  const from = vi.spyOn(Buffer, "from");
  const result = await createNodeFsBridge(fs).readFile("/file", "utf8");
  expect(result.length).toBe(size);
  expect(result[0]).toBe("a");
  expect(result.at(-1)).toBe("a");
  const copies = from.mock.calls.filter(([value]) => ArrayBuffer.isView(value) && value.byteLength === size);
  expect(copies.length).toBe(0);
});

const encodings = ["ascii", "utf8", "utf-8", "utf16le", "utf-16le", "ucs2", "ucs-2", "base64", "base64url", "latin1", "binary", "hex"];

it.each(encodings.flatMap(encoding => [encoding, encoding.toUpperCase()]))("decodes only the read view with Node encoding %s", async encoding => {
  if (!Buffer.isEncoding(encoding)) throw new Error("Missing Node encoding");
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = Uint8Array.of(99, 0, 65, 0xc3, 0xa9, 0xff, 98).subarray(1, 6);
  vi.spyOn(runtime, "readFuseFile").mockResolvedValue(bytes);
  const expected = Buffer.from(bytes).toString(encoding);
  expect(await createNodeFsBridge(fs).readFile("/file", encoding)).toBe(expected);
});

it.each([false, true])("holds the read reservation through decoding (throws=%s)", async throws => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  const release = vi.fn();
  const reserveReadFile = vi.fn(() => release);
  const failure = new Error("decode failed");
  const bridge = createFsBridge(fs, {
    reserveReadFile,
    codec: {
      isEncoding: Buffer.isEncoding,
      encode: text => new TextEncoder().encode(text),
      decode(bytes) {
        expect(reserveReadFile).toHaveBeenCalledOnce();
        expect(release).not.toHaveBeenCalled();
        if (throws) throw failure;
        return new TextDecoder().decode(bytes);
      }
    }
  });
  if (throws) await expect(bridge.readFile("/file", "utf8")).rejects.toBe(failure);
  else expect(await bridge.readFile("/file", "utf8")).toBe("A");
  expect(release).toHaveBeenCalledOnce();
});

it("retains a cancelled Node read reservation until the backend settles", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  const entered = Promise.withResolvers<void>();
  const read = Promise.withResolvers<Uint8Array>();
  vi.spyOn(fs, "read").mockImplementation(() => { entered.resolve(); return read.promise; });
  const released = Promise.withResolvers<void>();
  const release = vi.fn(() => released.resolve());
  const controller = new AbortController();
  const bridge = createNodeFsBridge(fs, { reserveReadFile: () => release });
  const pending = bridge.readFile("/file", { encoding: "utf8", signal: controller.signal });
  await entered.promise;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "ABORT_ERR" });
  expect(release).not.toHaveBeenCalled();
  read.resolve(Uint8Array.of(65));
  await released.promise;
  expect(release).toHaveBeenCalledOnce();
});
