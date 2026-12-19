import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./tiff-alias-input-fixtures.json" with { type: "json" };

for (const fixture of fixtures.images) {
    for (const retained of [false, true]) {
        it(`reads ${fixture.coder} suffixes, registered prefixes and literal colons (retained=${retained})`, async () => {
            const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
            const bytes = Buffer.from(fixture.input, "base64");
            const files = new Map<string, Uint8Array>([[`input.${fixture.coder}`, bytes], ["input.bin", bytes], ["photo:input.tif", bytes]]);
            for (const [path, data] of files) await writeFuseFile(filesystem, `/${path}`, data);
            const input = retained ? { filesystem, cwd: "/" } : files;
            for (const path of [`input.${fixture.coder}`, `${fixture.coder}:input.${fixture.coder}`, `${fixture.coder.toUpperCase()}:input.bin[0]`, "photo:input.tif"]) {
                expect(await runConvertCli([path, "-depth", "8", "out.png"], input)).toMatchObject({ exitCode: 0, stderr: "" });
                const image = decodeImage(retained ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!);
                expect(image).toMatchObject({ width: fixture.width, height: fixture.height });
                for (const { x, y, rgba } of fixture.samples) {
                    const offset = (y * fixture.width + x) * 4;
                    expect([...image.data.subarray(offset, offset + 4)]).toEqual(rgba);
                }
                for (const flags of [[], ["-ping"]]) {
                    expect(await runIdentifyCli([...flags, "-format", "%m %w %h;", path], input))
                        .toMatchObject({ exitCode: 0, stderr: "", stdout: "TIFF 64 64;" });
                }
            }
        });
    }

    it(`supports synchronous ${fixture.coder} conversion and identify`, () => {
        const files = new Map([["input.tif", Buffer.from(fixture.input, "base64")]]);
        const path = `${fixture.coder}:input.tif`;
        expect(runConvertCliSync([path, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(decodeImage(files.get("out.png")!)).toMatchObject({ width: 64, height: 64 });
        expect(runIdentifyCliSync(["-format", "%m %w %h;", path], files)).toMatchObject({ exitCode: 0, stderr: "", stdout: "TIFF 64 64;" });
    });

    it(`keeps ${fixture.coder} metadata cheap and preserves output when storage is exhausted`, async () => {
        const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
        const bytes = Buffer.from(fixture.input, "base64");
        await writeFuseFile(filesystem, "/input.tif", bytes);
        await writeFuseFile(filesystem, "/out.png", Uint8Array.of(42));
        const input = { filesystem, cwd: "/" };
        const limits = ["-limit", "memory", "0", "-limit", "disk", "0"];
        const path = `${fixture.coder}:input.tif`;
        const read = vi.spyOn(filesystem, "read");
        expect(await runIdentifyCli(["-ping", "-format", "%w %h", path], input))
            .toMatchObject({ exitCode: 0, stderr: "", stdout: "64 64" });
        expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length);
        expect(await runConvertCli([...limits, path, "out.png"], input))
            .toMatchObject({ exitCode: 1, stderr: expect.stringContaining("resource limit exceeded") });
        expect(await readFuseFile(filesystem, "/out.png")).toEqual(Uint8Array.of(42));
    });
}
