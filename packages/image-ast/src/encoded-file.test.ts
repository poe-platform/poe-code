import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import sharp, { decodeImage, tryImageFile } from "./index.js";

it.each(["complete", "truncated", "cleanup failure"])("publishes an encoded snapshot: %s", async mode => {
    const bytes = await sharp({ create: { width: 17, height: 11, channels: 4, background: "red" } }).png().toBuffer();
    const { data: ignored, ...image } = decodeImage(bytes), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = new Uint8Array([7, 8, 9]);
    await writeFuseFile(fs, "/out.png", original);
    let retired = false;
    const cleanupError = new Error("snapshot cleanup failed");
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file snapshot I/O forbidden"); };
        if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
            const result=await target.publish!(...args);
            expect(retired).toBe(true);
            return result;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const info = { format: "png", width: image.width, height: image.height, channels: 4, premultiplied: false, size: bytes.length };
    const result = tryImageFile({ image: { ...image, position: 123 }, storage: {
        allocate() { throw new Error("snapshot must not allocate pixels"); },
        async read() { throw new Error("snapshot must not read pixels"); },
        async write() { throw new Error("snapshot must not write pixels"); }
    }, encoded: { info, source: { size: bytes.length, async read(position, length) {
        expect(retired).toBe(false); expect(length).toBeLessThanOrEqual(16384);
        return bytes.subarray(position, position + length - (mode === "truncated" ? 1 : 0));
    } } }, async close() { retired = true; if (mode === "cleanup failure") throw cleanupError; } }, "/out.png", { filesystem, workingDirectory: "/" }, { format: "png" });
    if (mode === "complete") {
        expect(await result).toEqual(info);
        expect(await readFuseFile(fs, "/out.png")).toEqual(bytes);
    } else {
        if (mode === "cleanup failure") await expect(result).rejects.toBe(cleanupError);
        else await expect(result).rejects.toThrow("Truncated encoded image snapshot");
        expect(await readFuseFile(fs, "/out.png")).toEqual(original);
    }
    expect(retired).toBe(true);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["out.png"]);
});
it("owns published chunks when an encoded source lends its read window", async () => {
    const width = 101, height = 101, pixels = new Uint8Array(width * height * 4);
    let random = 1234567;
    for (let i = 0; i < pixels.length; i++) { random ^= random << 13; random ^= random >>> 17; random ^= random << 5; pixels[i] = random & 255; }
    const bytes = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
    expect(bytes.length).toBeGreaterThan(32768);
    const { data: ignored, ...image } = decodeImage(bytes), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const window = new Uint8Array(16384);
    let retired = false;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
            const source=args[2];
            const chunks: Uint8Array[] = [];
            for await (const chunk of source) chunks.push(chunk);
            expect(retired).toBe(true);
            const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
            let offset = 0;
            for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
            expect(output).toEqual(bytes);
            return target.publish!(args[0],args[1],(async function*(){yield output;})(),args[3]);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const info = { format: "png", width, height, channels: 4, premultiplied: false, size: bytes.length };
    expect(await tryImageFile({ image: { ...image, position: 123 }, storage: {
        allocate() { throw new Error("unexpected pixel allocation"); }, async read() { throw new Error("unexpected pixel read"); }, async write() { throw new Error("unexpected pixel write"); }
    }, encoded: { info, source: { size: bytes.length, async read(position, length) { window.set(bytes.subarray(position, position + length)); return window.subarray(0, length); } } }, async close() { retired = true; } }, "/out.png", { filesystem, workingDirectory: "/" }, { format: "png" })).toEqual(info);
});
