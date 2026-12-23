import { Buffer } from "node:buffer";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./tiff-selected-scene.json" with { type: "json" };

// Recorded three-page TIFF and native ImageMagick 7.1.2-35 results.
for (const retained of [false, true]) {
    it.each([
        { input: "/pages.tif", operations: [], pages: [0, 1, 2], start: 0 },
        { input: "/pages.tif[1]", operations: [], pages: [1], start: 1 },
        { input: "/pages.tif[2,0,2]", operations: [], pages: [2, 0, 2], start: 2 },
        { input: "/pages.tif", operations: ["-reverse"], pages: [2, 1, 0], start: 2 },
        { input: "/pages.tif[2,0,2]", operations: ["-scene", "4"], pages: [2, 0, 2], start: 4 },
        { input: "/pages.tif[1]", operations: ["-scene", "0"], pages: [1], start: 0 }
    ])(`inherits TIFF PageNumber in intermediate and final writes (retained=${retained}): %j`, async ({ input, operations, pages, start }) => {
        const source = Uint8Array.from(Buffer.from(fixture.tiff, "hex"));
        const files = new Map([["/pages.tif", source]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/pages.tif", source);
        const args = ["-limit", "width", "8", input, ...operations, "-compress", "None", "-write", "/copy.tif", "/out.tif"];
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        for (const path of ["/copy.tif", "/out.tif"]) {
            const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const little = bytes[0] === 73;
            let directory = view.getUint32(4, little);
            for (const [index, page] of pages.entries()) {
                expect(directory).toBeGreaterThan(0);
                const count = view.getUint16(directory, little);
                let pageNumber: number[] | undefined;
                for (let entry = 0; entry < count; entry++) {
                    const at = directory + 2 + entry * 12;
                    if (view.getUint16(at, little) !== 297) continue;
                    expect(view.getUint16(at + 2, little)).toBe(3);
                    expect(view.getUint32(at + 4, little)).toBe(2);
                    pageNumber = [view.getUint16(at + 8, little), view.getUint16(at + 10, little)];
                }
                expect(pageNumber).toEqual([start + index, pages.length]);
                const expected = fixture.pages[page]!;
                const rgb = Buffer.from(expected.rgb, "hex");
                const rgba = Uint8Array.from(Array.from({ length: rgb.length / 3 }, (_, pixel) => [...rgb.subarray(pixel * 3, pixel * 3 + 3), 255]).flat());
                expect(decodeImage(bytes, { page: index })).toMatchObject({
                    width: expected.width, height: expected.height, data: rgba,
                    orientation: expected.orientation,
                    resolution: { x: expected.resolutionX, y: expected.resolutionY, unit: expected.unit === 2 ? "inch" : "cm" }
                });
                directory = view.getUint32(directory + 2 + count * 12, little);
            }
            expect(directory).toBe(0);
        }
    });

    it(`rejects selected pages over the width limit before writing (retained=${retained})`, async () => {
        const source = Uint8Array.from(Buffer.from(fixture.tiff, "hex"));
        const files = new Map([["/pages.tif", source]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/pages.tif", source);
        const args = ["-limit", "width", "1", "/pages.tif[1]", "/out.tif"];
        const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("width");
        if (retained) await expect(readFuseFile(filesystem, "/out.tif")).rejects.toThrow();
        else expect(files.has("/out.tif")).toBe(false);
    });
}
