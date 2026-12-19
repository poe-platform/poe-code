import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli } from "./index.js";
import fixtures from "./cmyk-roundtrip-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-38 Q16-HDRI bytes. Scale2x and point sampling
// duplicate these distinct pixels without changing their fractional RGB values.
for (const fixture of fixtures) {
    for (const retained of [false, true]) {
        it.each([{ name: "direct", operation: [] }, { name: "magnify", operation: ["-magnify"] }, { name: "sample", operation: ["-sample", "200%"] }])(`retains fractional CMYK round trips, alpha=${fixture.alpha}, retained=${retained}, $name`, async ({ operation }) => {
            const input = Buffer.from(fixture.miff, "base64");
            const files = new Map<string, Uint8Array>([["/in.miff", input]]);
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            if (retained) await writeFuseFile(fs, "/in.miff", input);
            const result = await runConvertCli(["/in.miff", "-colorspace", "sRGB", ...operation,
                "-depth", "16", "-endian", "MSB", "-write", "cmyka:/out",
                "-depth", "8", "-write", "cmyka:/out8", "-depth", "16", "-write", "rgba:/rgba",
                "-format", "%wx%h %[colorspace] %X %Y %W %H", "info:/meta"], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const scale = operation.length ? 2 : 1;
            const reference = Buffer.from(fixture.cmyka, "hex");
            const expected = Buffer.concat(Array.from({ length: 2 * scale }, (_, y) =>
                Array.from({ length: 3 * scale }, (_, x) => {
                    const offset = (Math.floor(y / scale) * 3 + Math.floor(x / scale)) * 10;
                    return reference.subarray(offset, offset + 10);
                })).flat());
            const actual = retained ? await readFuseFile(fs, "/out") : files.get("/out")!;
            expect(Buffer.from(actual)).toEqual(expected);
            if (!operation.length) {
                for (const [path, expected] of [["/out8", fixture.cmyka8], ["/rgba", fixture.rgba16]]) {
                    const bytes = retained ? await readFuseFile(fs, path!) : files.get(path!)!;
                    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
                }
            }
            const meta = retained ? await readFuseFile(fs, "/meta") : files.get("/meta")!;
            expect(Buffer.from(meta).toString()).toBe(`${3 * scale}x${2 * scale} sRGB +0 +0 ${3 * scale} ${2 * scale}`);
        });
    }
}

it("preserves fractional RGB and exact alpha across retained output chunks", async () => {
    const fixture = fixtures[2]!;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.miff", Buffer.from(fixture.miff, "base64"));
    const result = await runConvertCli(["/in.miff", "-colorspace", "sRGB", "-sample", "600x2!",
        "-depth", "16", "-endian", "MSB", "cmyka:/out"], { filesystem: fs, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const reference = Buffer.from(fixture.cmyka, "hex");
    const expected = Buffer.concat(Array.from({ length: 6 }, (_, pixel) =>
        Array.from({ length: 200 }, () => reference.subarray(pixel * 10, pixel * 10 + 10))).flat());
    expect(Buffer.from(await readFuseFile(fs, "/out"))).toEqual(expected);
});
