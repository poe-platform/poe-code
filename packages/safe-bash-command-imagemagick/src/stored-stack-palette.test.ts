import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { StoredImageStack, magickInput, type StoredMagickImage } from "./stored-stack.js";
import { encodeMapFromStorage } from "./map-output.js";
import { runConvertCli } from "./index.js";

it.each([undefined, 255, 64, 0])("preserves palette bytes across the shared 32-frame cache with alpha=%s", async alpha => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const write = vi.spyOn(storage, "write");
    const stack = new StoredImageStack(storage, signal), nested = new StoredImageStack(storage, signal, stack);
    try {
        const position = storage.allocate(4);
        await storage.write(position, Uint8Array.of(255, 0, 0, alpha ?? 255));
        const image: StoredMagickImage = { position, width: 1, height: 1, channels: 4, format: "png", depth: "uchar", space: "srgb", hasAlpha: alpha !== undefined && alpha < 255, density: 72,
            isPalette: true, pngPalette: { bytes: Uint8Array.of(255, 0, 0), depth: 1, ...(alpha === undefined ? {} : { transparency: Uint8Array.of(alpha) }) } };
        await stack.push(image);
        const before: Uint8Array[] = [];
        for await (const chunk of encodeMapFromStorage((await stack.get(0))!, storage, signal)) before.push(chunk);
        expect(before.flatMap(chunk => [...chunk])).toEqual([255, 0, 0, 0]);
        for (let sceneIdx = 1; sceneIdx < 32; sceneIdx++) await nested.push({ ...image, [magickInput]: { sceneIdx } });
        expect(await stack.get(0)).toBe(image);
        // Touch the other 31 records so the parent frame is again the oldest.
        for (let index = 0; index < nested.length; index++) await nested.get(index);
        await nested.push({ ...image, [magickInput]: { sceneIdx: 32 } });
        const restored = (await stack.get(0))!;
        expect(restored).not.toBe(image);
        expect(restored.pngPalette?.bytes).toBeInstanceOf(Uint8Array);
        expect(restored.pngPalette).toEqual(image.pngPalette);
        if (alpha !== undefined) expect(restored.pngPalette?.transparency).toBeInstanceOf(Uint8Array);
        const after: Uint8Array[] = [];
        for await (const chunk of encodeMapFromStorage(restored, storage, signal)) after.push(chunk);
        expect(after).toEqual(before);
        // Reusing a restored palette must keep its existing backing region too.
        await nested.push({ ...restored, geometry: "1x1" });
        expect(write.mock.calls.filter(([, bytes]) => bytes.length === 3 && bytes[0] === 255)).toHaveLength(1);
        expect(write.mock.calls.every(([, bytes]) => bytes.length <= 4096)).toBe(true);
    } finally { await storage.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each(["success", "abort", "error"] as const)("retains 33 distinct PNG palette records and cleans scratch after %s", async outcome => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    expect((await runConvertCli(["xc:red", "PNG8:palette.png"], files)).exitCode).toBe(0);
    const png = files.get("palette.png")!;
    expect(decodeImage(png).pngPalette?.bytes).toBeInstanceOf(Uint8Array);
    files.clear();
    const names = Array.from({ length: 33 }, (_, index) => `frame-${index}.png`);
    for (const name of names) { files.set(name, png); await writeFuseFile(fs, "/" + name, png); }
    const args = [...names, "-delete", "1-32", outcome === "success" ? "map:out.map" : "map:-"];
    if (outcome === "success") {
        const expected = await runConvertCli(args, files);
        expect(expected.exitCode).toBe(0);
        expect(await runConvertCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
        expect(await readFuseFile(fs, "/out.map")).toEqual(files.get("out.map"));
        names.push("out.map");
    } else {
        const controller = new AbortController(), failure = new Error("stop palette output");
        const stdout = { async write() { if (outcome === "abort") controller.abort(failure); else throw failure; } };
        const result = runConvertCli(args, { filesystem: fs, cwd: "/", stdout }, undefined, controller.signal);
        if (outcome === "abort") await expect(result).rejects.toBe(failure);
        else expect(await result).toEqual({ exitCode: 1, stdout: "", stderr: "magick: stop palette output\n" });
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(names.sort());
});
