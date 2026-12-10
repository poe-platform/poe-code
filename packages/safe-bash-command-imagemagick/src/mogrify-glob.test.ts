import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, symlinkFusePath, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each(["[ab].png", "[a-b].png", "?.png", "*.png", "{a,b}.png"])(`expands literal mogrify patterns: %s (${mode})`, async pattern => {
        const source = await sharp(new Uint8Array([255, 0, 0, 0, 255, 0]), { raw: { width: 2, height: 1, channels: 3 } }).png().toBuffer();
        for (const format of [undefined, "gif"]) {
            const files = new Map([["/images/a.png", source], ["/images/b.png", source]]);
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await mkdirFusePath(filesystem, "/images");
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const argv = ["mogrify", "-negate", ...(format ? ["-format", format] : []), `/images/${pattern}`];
            const result = mode === "sync" ? runMagickCliSync(argv, files)
                : await runMagickCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
            expect(result.exitCode, result.stderr).toBe(0);
            for (const name of ["a", "b"]) {
                const output = `/images/${name}.${format ?? "png"}`;
                const bytes = mode === "retained" ? await readFuseFile(filesystem, output) : files.get(output)!;
                expect(Array.from(decodeImage(bytes).data)).toEqual([0, 255, 255, 255, 255, 0, 255, 255]);
                if (format) expect(mode === "retained" ? await readFuseFile(filesystem, `/images/${name}.png`) : files.get(`/images/${name}.png`)).toEqual(source);
            }
        }
    });
    it(`retains no-match errors (${mode})`, async () => {
        const files = new Map<string, Uint8Array>();
        const argv = ["mogrify", "-negate", "[z].png"];
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const result = mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "retained" ? { filesystem: (fixtureFs1), cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("[z].png");
        expect(files.size).toBe(0);
    });
}

it("expands relative symlink names and replaces links without editing their targets", async () => {
    const source = await sharp(new Uint8Array([255, 0, 0]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await mkdirFusePath(filesystem, "/images");
    await writeFuseFile(filesystem, "/original.png", source);
    await symlinkFusePath(filesystem, "/original.png", "/images/a.png");
    await writeFuseFile(filesystem, "/images/.hidden.png", source);
    await mkdirFusePath(filesystem, "/images/directory.png");
    const result = await runMagickCli(["mogrify", "-negate", "*.png"], { filesystem:filesystem, cwd: "/images" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect((await statFusePath(filesystem, "/images/a.png", { followFinal: false })).type).toBe("file");
    expect(Array.from(decodeImage(await readFuseFile(filesystem, "/images/a.png")).data)).toEqual([0, 255, 255, 255]);
    expect(await readFuseFile(filesystem, "/original.png")).toEqual(source);
    expect(await readFuseFile(filesystem, "/images/.hidden.png")).toEqual(source);
});

it("does not expand option arguments or wildcard parent directories", async () => {
    const source = await sharp(new Uint8Array([255, 0, 0]), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
    const files = new Map([["/a.png", source]]);
    const result = await runMagickCli(["mogrify", "-set", "comment", "[ab].png", "-negate", "/*.png"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(new TextDecoder().decode(files.get("/a.png"))).toContain("[ab].png");
    const unmatched = await runMagickCli(["mogrify", "-negate", "/im?ges/*.png"], files);
    expect(unmatched.exitCode).toBe(1);
});

it("reports unsupported directory bytes without modifying replacement filenames", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    await writeFuseFile(memory, "/�", new TextEncoder().encode("keep"));
    const native = memory;
    const filesystem = new Proxy(native, { get(target, key) {
        if (key === "readdir") return async (...args: Parameters<typeof native.readdir>) => {
            const page = await native.readdir(...args);
            return { entries: [...page.entries, { name: Uint8Array.of(0xff), type: "file" as const, nextOffset: (page.entries.at(-1)?.nextOffset ?? 0n) + 1n }], eof: true };
        };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await runMagickCli(["mogrify", "-negate", "/*"], { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/ENOTSUP.*UTF-8/);
    expect(new TextDecoder().decode(await readFuseFile(memory, "/�"))).toBe("keep");
    expect((await readFuseDirectory(memory, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["�"]);
});

it("preserves a leading BOM when a mogrify glob selects a filename", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const source = await sharp(new Uint8Array([255, 0, 0]), {raw: {width: 1, height: 1, channels: 3}}).png().toBuffer();
    await writeFuseFile(memory, "/\ufeffimage.png", source);
    await writeFuseFile(memory, "/image.png", source);
    const result = await runMagickCli(["mogrify", "-negate", "/\ufeff*.png"], {filesystem: memory, cwd: "/"});
    expect(result.exitCode, result.stderr).toBe(0);
    expect(decodeImage(await readFuseFile(memory, "/\ufeffimage.png")).data).toEqual(Uint8Array.of(0, 255, 255, 255));
    expect(await readFuseFile(memory, "/image.png")).toEqual(source);
});
