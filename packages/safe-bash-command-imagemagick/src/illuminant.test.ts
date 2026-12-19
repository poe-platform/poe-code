import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI. Relabel before raw export to retain working channels.
const conversions = [
    { space: "Lab", d50: "8d2c784d502f8080", d65: "8d2c79bd5f468080" },
    { space: "XYZ", d50: "34c93b10826a8080", d65: "34c93b10826a8080" },
    { space: "Luv", d50: "8d2c46c54ae18080", d65: "8d2c4ca358b48080" },
    { space: "LCHab", d50: "8d2cb06eb97e8080", d65: "8d2ca151b84c8080" },
    { space: "LCHuv", d50: "8d2cc93baae18080", d65: "8d2cb8dbaae88080" },
];
const cases = conversions.flatMap(({ space, d50, d65 }) => [
    { name: `${space} D50`, options: ["-illuminant", "D50", "-colorspace", space], hex: d50 },
    { name: `${space} D65`, options: ["-illuminant", "D65", "-colorspace", space], hex: d65 },
    { name: `${space} roundtrip`, options: ["-illuminant", "D50", "-colorspace", space, "-colorspace", "sRGB"], hex: "45498a8abcbb8080" },
]);
cases.push(
    { name: "later setting leaves existing channels unchanged", options: ["-colorspace", "Lab", "-illuminant", "D50"], hex: "8d2c79bd5f468080" },
    { name: "reset to default", options: ["-illuminant", "D50", "+illuminant", "ignored", "-colorspace", "Lab"], hex: "8d2c79bd5f468080" },
    { name: "changed white point on inverse", options: ["-illuminant", "D50", "-colorspace", "Lab", "-illuminant", "D65", "-colorspace", "sRGB"], hex: "0000944bdb828080" },
    { name: "Lab to XYZ with changed white point", options: ["-illuminant", "D50", "-colorspace", "Lab", "-illuminant", "D65", "-colorspace", "XYZ"], hex: "3b9c4309b4bf8080" },
    { name: "case insensitive", options: ["-illuminant", "d50", "-colorspace", "Lab"], hex: "8d2c784d502f8080" },
);

for (const [white, hex] of [
    ["A", "8d2c6b8818db8080"], ["B", "8d2c759952028080"], ["C", "8d2c769b637f8080"],
    ["D55", "8d2c7912565b8080"], ["D75", "8d2c79d265558080"], ["E", "8d2c74ad5aca8080"],
    ["F2", "8d2c757c443e8080"], ["F7", "8d2c79bf5f358080"], ["F11", "8d2c73bb41688080"],
    ["Undefined", "8d2c79bd5f468080"],
] as const) cases.push({ name: `Lab ${white}`, options: ["-illuminant", white, "-colorspace", "Lab"], hex });

for (const retained of [false, true]) {
    it(`${retained ? "retained" : "buffered"}: D65 preserves the 2x2 PNG control`, async () => {
        const pixels = Uint8Array.of(10,20,30,255,60,70,80,255,150,160,170,255,200,210,220,255);
        const files = new Map([["/in.rgba", pixels]]);
        expect(runMagickCliSync(["-size", "2x2", "-depth", "8", "rgba:/in.rgba", "PNG32:/in.png"], files).exitCode).toBe(0);
        const fs = createMemoryFuseFileSystem();
        try {
            await writeFuseFile(fs, "/in.png", files.get("/in.png")!);
            const args = ["/in.png", "-illuminant", "D65", "-depth", "8", "rgba:/out"];
            const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(retained ? await readFuseFile(fs, "/out") : files.get("/out")).toEqual(pixels);
        } finally { await fs.destroy(); }
    });
    it(`${retained ? "retained" : "buffered"}: restores D65 after a respected parenthesis scope`, async () => {
        const args = ["-respect-parentheses", "(", "-illuminant", "D50", "xc:#458abc80", "-colorspace", "Lab", ")", "-colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:/out"];
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        try {
            const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(Buffer.from(retained ? await readFuseFile(fs, "/out") : files.get("/out")!).toString("hex")).toBe("0000944bdb828080");
        } finally { await fs.destroy(); }
    });
    it.each(cases)(`${retained ? "retained" : "buffered"}: $name`, async ({ options, hex }) => {
        const argv = ["xc:#458abc80", ...options, "-set", "colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:/out"];
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        try {
            const result = retained ? await runMagickCli(argv, { filesystem: fs, cwd: "/" }) : runMagickCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            expect(Buffer.from(retained ? await readFuseFile(fs, "/out") : files.get("/out")!).toString("hex")).toBe(hex);
        } finally { await fs.destroy(); }
    });
    it.each([
        { args: ["-illuminant", "bogus", "-size", "999999999x999999999", "xc:red", "rgba:/out"], error: "unrecognized illuminant" },
        { args: ["xc:red", "-illuminant", "rgba:/out"], error: "missing an argument" },
        { args: ["-illuminant", "12x2", "-size", "999999999x999999999", "xc:red", "rgba:/out"], error: "unrecognized illuminant" },
    ])(`${retained ? "retained" : "buffered"}: rejects invalid operands before output: $args`, async ({ args, error }) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", sentinel]]);
        const fs = createMemoryFuseFileSystem();
        try {
            await writeFuseFile(fs, "/out", sentinel);
            const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain(error);
            expect(retained ? await readFuseFile(fs, "/out") : files.get("/out")).toEqual(sentinel);
        } finally { await fs.destroy(); }
    });
}
