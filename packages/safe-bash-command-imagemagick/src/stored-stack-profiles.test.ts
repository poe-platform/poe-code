import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { StoredImageStack, magickInput, type StoredMagickImage } from "./stored-stack.js";
import { readExifTextProperties } from "./exif-text.js";
import { runConvertCli } from "./index.js";

const exif = new Uint8Array(Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex"));
const xmp = new TextEncoder().encode("<x/>");

it.each([xmp, new Uint8Array(4097).fill(120)])("restores byte profiles after shared-cache eviction with XMP length $length", async xmp => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const write = vi.spyOn(storage, "write");
    const stack = new StoredImageStack(storage, signal), nested = new StoredImageStack(storage, signal, stack);
    const profiles = { exif, xmp, icc: Uint8Array.of(1, 2), app1: Uint8Array.of(3, 4), iptc: Uint8Array.of(5, 6), photoshop: Uint8Array.of(7, 8) };
    const image: StoredMagickImage = { position: 0, width: 1, height: 1, channels: 4, format: "png", depth: "uchar", space: "srgb", hasAlpha: true, density: 72,
        virtualCanvas: { width: 3, height: 2, x: 1, y: -1 }, ...profiles, delay: Object.assign(Array<number>(3), { 0: 10, 2: 30 }), disposal: 2, properties: { comment: "😀" },
        gifApplications: { test: Uint8Array.of(9, 10) }, gifCommentBytes: Uint8Array.of(11, 12),
        [magickInput]: { filePath: "images/😀", sceneIdx: 0 } };
    try {
        await stack.push(image);
        const before = readExifTextProperties((await stack.get(0))!.exif!);
        expect(before).toEqual({ "exif:Orientation": "6" });
        for (let sceneIdx = 1; sceneIdx < 32; sceneIdx++) await nested.push({ ...image, [magickInput]: { sceneIdx } });
        expect(await stack.get(0)).toBe(image);
        for (let index = 0; index < nested.length; index++) await nested.get(index);
        await nested.push({ ...image, [magickInput]: { sceneIdx: 32 } });
        const restored = (await stack.get(0))!;
        expect(restored).not.toBe(image);
        for (const source of [restored, (await nested.get(0))!]) {
            for (const [name, bytes] of Object.entries(profiles)) {
                expect(source[name as keyof typeof profiles]).toBeInstanceOf(Uint8Array);
                expect(source[name as keyof typeof profiles]).toEqual(bytes);
            }
            expect(readExifTextProperties(source.exif!)).toEqual(before);
            expect(source.gifApplications).toEqual(image.gifApplications);
            expect(source.gifCommentBytes).toEqual(image.gifCommentBytes);
            expect(source.properties).toEqual(image.properties);
            expect(source.disposal).toBe(image.disposal);
            expect(source.virtualCanvas).toEqual(image.virtualCanvas);
            expect(await source.storedDelay!.at(0)).toBe(10);
            expect(await source.storedDelay!.at(1)).toBeUndefined();
            expect(await source.storedDelay!.at(2)).toBe(30);
        }
        expect(restored[magickInput]).toEqual(image[magickInput]);
        await nested.push({ ...restored, geometry: "1x1" });
        for (const bytes of Object.values(profiles)) for (let offset = 0; offset < bytes.length; offset += 4096) {
            const expected = bytes.subarray(offset, offset + 4096);
            expect(write.mock.calls.filter(([, chunk]) => chunk.length === expected.length && chunk.every((byte, index) => byte === expected[index]))).toHaveLength(1);
        }
        expect(write.mock.calls.every(([, bytes]) => bytes.length <= 4096)).toBe(true);
    } finally { write.mockRestore(); await storage.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("formats EXIF and preserves both profiles through PNG after retaining 33 distinct records", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const png = encodeImage({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false, exif, xmp }, { format: "png" }).data;
    expect(decodeImage(png)).toMatchObject({ exif, xmp });
    await writeFuseFile(fs, "/input.png", png);
    const args = ["input.png", "(", ...Array.from({ length: 32 }, () => "input.png"), ")", "-delete", "1-32", "-format", "%[exif:Orientation]", "-write", "info:", "out.png"];
    expect(await runConvertCli(args, { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stdout: "6", stderr: "" });
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toMatchObject({ exif, xmp });
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png", "out.png"]);
});

it.each(["abort", "error"] as const)("cleans caller storage without publishing after profile write %s", async outcome => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const png = encodeImage({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false, exif, xmp }, { format: "png" }).data;
    const original = Uint8Array.of(9);
    await writeFuseFile(fs, "/input.png", png); await writeFuseFile(fs, "/out.png", original);
    const controller = new AbortController(), failure = new Error("profile write failed");
    const originalWrite = PagedStorage.prototype.write;
    const write = vi.spyOn(PagedStorage.prototype, "write").mockImplementation(async function (this: PagedStorage, position, bytes) {
        if (bytes.length === exif.length && bytes.every((byte, index) => byte === exif[index])) {
            if (outcome === "abort") controller.abort(failure);
            throw failure;
        }
        return originalWrite.call(this, position, bytes);
    });
    const close = vi.spyOn(PagedStorage.prototype, "close"), publish = vi.spyOn(fs, "publish");
    try {
        const result = runConvertCli(["input.png", "out.png"], { filesystem: fs, cwd: "/" }, undefined, controller.signal);
        if (outcome === "abort") await expect(result).rejects.toBe(failure);
        else expect(await result).toEqual({ exitCode: 1, stdout: "", stderr: "magick: profile write failed\n" });
        expect(close).toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
        expect(await readFuseFile(fs, "/out.png")).toEqual(original);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png", "out.png"]);
    } finally { write.mockRestore(); close.mockRestore(); publish.mockRestore(); }
});
