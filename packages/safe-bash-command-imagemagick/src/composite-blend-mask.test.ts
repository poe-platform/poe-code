import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI results.
const cases = [
    { alpha: 128, mask: 0, hex: "0000ff80" },
    { alpha: 128, mask: 128, hex: "5800a7c0" },
    { alpha: 128, mask: 255, hex: "84007bff" },
    { alpha: 255, mask: 0, hex: "0000ffff" },
    { alpha: 255, mask: 128, hex: "2d00d2ff" },
    { alpha: 255, mask: 255, hex: "5900a6ff" },
    { alpha: 128, mask: undefined, hex: "84007bac" },
    { alpha: 255, mask: undefined, hex: "5900a6ff" },
];

for (const retained of [false, true]) {
    for (const { alpha, mask, hex } of cases) {
        it(`Blend preserves destination alpha ${alpha}, mask ${mask} (retained=${retained})`, async () => {
            const pam = (pixel: number[]) => Buffer.concat([
                Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
                Buffer.from(pixel),
            ]);
            const files = new Map<string, Uint8Array>([
                ["/dst.pam", pam([0, 0, 255, alpha])],
                ["/src.pam", pam([255, 0, 0, 255])],
                ["/mask.pam", pam([255, 255, 255, mask ?? 255])],
            ]);
            const args = ["/dst.pam", "/src.pam", ...(mask === undefined ? [] : ["/mask.pam"]),
                "-compose", "Blend", "-define", "compose:args=35", "-composite", "-depth", "8",
                "-write", "PNG32:/out.png", "rgba:/out.raw"];
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
            const png = retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
            expect(Buffer.from(raw).toString("hex")).toBe(hex);
            expect(Buffer.from(decodeImage(png).data).toString("hex")).toBe(hex);
        });
    }
}

for (const retained of [false, true]) for (const alphaMask of [false, true]) {
    it(`Blend masks across tile and row boundaries (retained=${retained}, alphaMask=${alphaMask})`, async () => {
        const width = 1025, height = 2;
        const maskedCases = cases.slice(0, 6);
        const png = (pixels: number[], hasAlpha: boolean) => encodeImage({ width, height,
            data: Uint8Array.from(pixels), hasAlpha, channels: hasAlpha ? 4 : 3,
            format: "png", space: "srgb", depth: "uchar", density: 72,
        }, { format: "png" }).data;
        const fixtures = Array.from({ length: width * height }, (_, i) => maskedCases[i % maskedCases.length]!);
        const files = new Map([
            ["/dst.png", png(fixtures.flatMap(({ alpha }) => [0, 0, 255, alpha]), true)],
            ["/src.png", png(fixtures.flatMap(() => [255, 0, 0, 255]), true)],
            ["/mask.png", png(fixtures.flatMap(({ mask }) => alphaMask
                ? [255, 255, 255, mask!] : [mask!, mask!, mask!, 255]), alphaMask)],
        ]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const args = ["/dst.png", "/src.png", "/mask.png", "-compose", "Blend", "-define", "compose:args=35",
            "-composite", "-depth", "8", "-write", "PNG32:/out.png", "rgba:/out.raw"];
        expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const expected = fixtures.map(({ hex }) => hex).join("");
        const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        const output = retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
        expect(Buffer.from(raw).toString("hex")).toBe(expected);
        expect(Buffer.from(decodeImage(output).data).toString("hex")).toBe(expected);
    });
}

for (const retained of [false, true]) {
    it(`does not repeat masked Blend with compose:tile (retained=${retained})`, async () => {
        const files = new Map([
            ["/base.ppm", Buffer.from("P3\n5 1\n255\n160 110 60 160 110 60 160 110 60 160 110 60 160 110 60\n")],
            ["/source.ppm", Buffer.from("P3\n2 1\n255\n10 20 30 90 110 130\n")],
            ["/mask.pgm", Buffer.from("P2\n2 1\n255\n0 255\n")],
        ]);
        const args = ["/base.ppm", "/source.ppm", "/mask.pgm", "-compose", "Blend", "-define", "compose:args=35",
            "-define", "compose:tile=true", "-composite", "-depth", "8", "rgba:/out.raw"];
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const raw = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(raw).toString("hex")).toBe("a06e3cff886e55ffa06e3cffa06e3cffa06e3cff");
    });
}
