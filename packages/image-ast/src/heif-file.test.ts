import "../tests/spill-storage.js";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { legacyHeifFixture } from "./legacy-heif-fixture.js";
import { decodeImage } from "./codecs/index.js";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";

it.each(["heic", "heif", "avif"] as const)(
  "uses injected retained file I/O for %s input, output, metadata and overlays",
  async (format) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const pixels = Uint8Array.from({ length: 37 * 29 * 4 }, (_, i) => (i * 43) % 256),
      bytes = legacyHeifFixture(decodeImage(pixels, { raw: { width: 37, height: 29, channels: 4 } }), { format });
    await writeFuseFile(fs, "/in", bytes);
    await writeFuseFile(fs, "/overlay", bytes);
    const guarded = new Proxy(fs, {
      get(target, key) {
        if (key === "readFile" || key === "writeFile")
          return () => {
            throw new Error("whole-file I/O forbidden");
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    const pipeline = (input: ReturnType<typeof sharp>, overlay: Uint8Array | string) =>
      input
        .resize(39, 33)
        .composite([{ input: overlay, left: 0, top: 0 }])
        .withMetadata({ density: 144, orientation: 6 })
        .png();
    const expected = pipeline(sharp(bytes), bytes).toBufferWithObjectSync(),
      info = await pipeline(sharp("/in", { filesystem: guarded }), "/overlay").toFile("/out");
    const actual = await readFuseFile(fs, "/out");
    expect(info).toEqual({ ...expected.info, size: actual.length });
    expect(sharp(actual).raw().toBufferSync()).toEqual(sharp(expected.data).raw().toBufferSync());
    expect(await sharp("/out", { filesystem: guarded }).metadata()).toEqual(
      sharp(actual).metadataSync()
    );
    expect((await readFuseDirectory(fs, "/")).map((e) => new TextDecoder().decode(e.name)).sort()).toEqual(["in", "out", "overlay"]);
  }
);

it.each(["cancel", "write"])(
  "keeps the destination and cleans retained storage after %s failure",
  async (phase) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const input = legacyHeifFixture(decodeImage(undefined, { create: { width: 531, height: 513, channels: 4, background: "red" } })),
      controller = new AbortController(),
      reason = new Error(phase);
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Uint8Array.of(42));
    let closed = 0;
    const guarded = new Proxy(fs, {
      get(target, key) {
        if (key === "readFile" || key === "writeFile")
          return () => {
            throw new Error("whole-file I/O forbidden");
          };
        if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
        if(key==="write")return async()=>{if(phase==="cancel")controller.abort(reason);throw reason;};
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    await expect(
      sharp("/in", { filesystem: guarded, signal: controller.signal }).png().toFile("/out")
    ).rejects.toBe(reason);
    expect(await readFuseFile(fs, "/out")).toEqual(Uint8Array.of(42));
    expect(closed).toBeGreaterThanOrEqual(1);
    expect((await readFuseDirectory(fs, "/")).map((e) => new TextDecoder().decode(e.name)).sort()).toEqual(["in", "out"]);
  }
);

it("owns the HEIF header when a range capability reuses subclass buffers", async () => {
  const {readHeifMetadataFromSource} = await import("./index.js");
  const bytes = legacyHeifFixture(decodeImage(undefined, {create: {width: 3, height: 2, channels: 4, background: "blue"}}), {format: "heif"});
  class BorrowedBytes extends Uint8Array {override slice(start?: number, end?: number) {return this.subarray(start, end);}}
  const loan = new BorrowedBytes(4096);
  const source = {size: bytes.length, async read(position: number, length: number) {loan.fill(0);loan.set(bytes.subarray(position, position + length));return loan.subarray(0, length);}};
  expect(await readHeifMetadataFromSource(source, new AbortController().signal)).toMatchObject({format: "heif", width: 3, height: 2});
});
