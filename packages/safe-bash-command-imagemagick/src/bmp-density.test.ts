import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
    Buffer.from("115bcb115bcbf53f1d33d977bb21f933d977bb21f9f53f1d115bcbbb21f9bb21f933d977", "hex")
]);
// Recorded ImageMagick 7.1.2-38 Q16-HDRI BMP3 output, excluding the resolution fields.
const header = "424d5a0000000000000036000000280000000400000003000000010018000000000024000000";
const raster = "cb5b11f921bbf921bb77d933f921bb77d933f921bb1d3ff5cb5b11cb5b111d3ff577d933";

for (const retained of [false, true]) {
    it.each([
        ["default", [], [0, 0]],
        ["72x96 inches", ["-units", "PixelsPerInch", "-density", "72x96"], [2834, 3779]],
        ["96x72 inches", ["-units", "PixelsPerInch", "-density", "96x72"], [3779, 2834]],
        ["150x300 inches", ["-units", "PixelsPerInch", "-density", "150x300"], [5905, 11811]],
        ["fractional centimeters", ["-units", "PixelsPerCentimeter", "-density", "28.35x37.8"], [2835, 3779]],
        ["integer centimeters", ["-units", "PixelsPerCentimeter", "-density", "28x38"], [2800, 3800]]
    ] as const)(`writes native BMP3 density for %s (retained=${retained})`, async (_name, options, expected) => {
        const args = ["/in.pam", ...options, "-compress", "None", "BMP3:/out.bmp"];
        const files = new Map([["/in.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const result = retained
            ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
            : await runConvertCli(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = retained ? await readFuseFile(fs, "/out.bmp") : files.get("/out.bmp")!;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect([view.getInt32(38, true), view.getInt32(42, true)]).toEqual(expected);
        expect(Buffer.from(bytes.subarray(0, 38)).toString("hex")).toBe(header);
        expect(Buffer.from(bytes.subarray(46)).toString("hex")).toBe("0000000000000000" + raster);
    });
}
