import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

function pam(values: number[], depth = 8, varyingAlpha = false): Uint8Array {
    const samples = values.flatMap((value, index) => [value, value, value, varyingAlpha ? [0, 64, 128, 255][index % 4]! : 255]);
    const header = new TextEncoder().encode(`P7\nWIDTH ${values.length}\nHEIGHT 1\nDEPTH 4\nMAXVAL ${depth === 8 ? 255 : 65535}\nTUPLTYPE RGB_ALPHA\nENDHDR\n`);
    // Multiplication by 257 repeats the byte in both halves of each Q16 sample.
    return Uint8Array.from([...header, ...samples.flatMap(value => depth === 8 ? [value] : [value, value])]);
}

async function run(mode: "buffered" | "retained", input: Uint8Array, options: string[]) {
    const args = ["/in.pam", ...options, "-depth", "8", ...(options.includes("-auto-threshold")
        ? ["-write", "rgba:/out", "-format", "%[auto-threshold:threshold]", "info:"] : ["rgba:/out"])];
    if (mode === "buffered") {
        const files = new Map([["/in.pam", input]]);
        const result = await runConvertCli(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        return { pixels: Buffer.from(files.get("/out")!).toString("hex"), threshold: result.stdout };
    }
    const filesystem = createMemoryFuseFileSystem();
    try {
        await writeFuseFile(filesystem, "/in.pam", input);
        const result = await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        return { pixels: Buffer.from(await readFuseFile(filesystem, "/out")).toString("hex"), threshold: result.stdout };
    } finally {
        await filesystem.destroy();
    }
}

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results: equality stays black,
// and the default synchronized mask also replaces alpha.
for (const mode of ["buffered", "retained"] as const) {
    for (const boundary of [90, 119]) {
        it.each([
            { depth: 8, intensity: "Rec709Luma" },
            { depth: 16, intensity: "Rec709Luma" },
            { depth: 8, intensity: "Average" },
        ])(`${mode}: gray ${boundary} at its Q16 threshold, $depth-bit $intensity`, async ({ depth, intensity }) => {
            const result = await run(mode, pam([boundary - 1, boundary, boundary + 1], depth), [
                "-intensity", intensity, "-threshold", String(boundary * 257),
            ]);
            expect(result.pixels).toBe("0000000000000000ffffffff");
        });
    }

    for (const varyingAlpha of [false, true]) {
        it.each([
            { method: "Otsu", values: Array.from({ length: 16 }, (_, i) => i * 17), black: 8, threshold: "46.6667%" },
            { method: "Kapur", values: Array.from({ length: 16 }, (_, i) => i * 17), black: 8, threshold: "46.6667%" },
            { method: "Otsu", values: [...Array<number>(10).fill(5), 30, 60, 90, 120, 180, 250], black: 13, threshold: "35.2941%" },
        ])(`${mode}: $method keeps equal samples black, varying alpha=${varyingAlpha}`, async ({ method, values, black, threshold }) => {
            const result = await run(mode, pam(values, 8, varyingAlpha), ["-intensity", "Rec709Luma", "-auto-threshold", method]);
            expect(result).toEqual({ pixels: "00000000".repeat(black) + "ffffffff".repeat(values.length - black), threshold });
        });
    }

    it.each([
        { name: "bimodal", values: [0, 0, 255, 255], operation: ["-auto-threshold", "Otsu"], black: 2 },
        { name: "flat", values: [90, 90, 90, 90], operation: ["-auto-threshold", "Otsu"], black: 0 },
        { name: "fixed 50%", values: [0, 90, 119, 127, 128, 255], operation: ["-threshold", "50%"], black: 4 },
    ])(`${mode}: preserves the $name control`, async ({ values, operation, black }) => {
        const result = await run(mode, pam(values), ["-intensity", "Rec709Luma", ...operation]);
        expect(result.pixels).toBe("00000000".repeat(black) + "ffffffff".repeat(values.length - black));
    });
}
