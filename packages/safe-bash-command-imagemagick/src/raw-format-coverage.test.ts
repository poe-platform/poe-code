import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { rawRasterInput } from "./raw-rgb.js";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI. Integer 64-bit import
// retains only a 32-bit quantum before scaling by the 64-bit range.
for (const retained of [false, true]) {
    it.each([
        { coder: "rgb", depth: 64, floating: false, hex: "000000ff000000ff" },
        { coder: "rgba", depth: 32, floating: false, hex: "004080ff004080ff" },
        { coder: "rgb", depth: 32, floating: false, hex: "004080ffff0040ff" },
        { coder: "rgba", depth: 32, floating: true, hex: "004080ff004080ff" },
    ])(`reads $coder $depth-bit samples, floating=$floating, retained=${retained}`, async ({ coder, depth, floating, hex }) => {
        const input = Buffer.alloc((coder === "rgb" ? 6 : 8) * depth / 8);
        for (let i = 0; i < input.length / (depth / 8); i++) {
            if (floating) input.writeFloatBE([0, 0.25, 0.5, 1][i % 4]!, i * 4);
            else if (depth === 32) input.writeUInt32BE([0, 0x40000000, 0x80000000, 0xffffffff][i % 4]!, i * 4);
            else input.writeBigUInt64BE([0n, 0x4000000000000000n, 0x8000000000000000n, 0xffffffffffffffffn][i % 4]!, i * 8);
        }
        const files = new Map<string, Uint8Array>([["/in", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in", input);
        const args = ["-size", "2x1", "-depth", String(depth), "-endian", "MSB", "-define", `quantum:format=${floating ? "floating-point" : "unsigned"}`, `${coder}:/in`, "-define", "quantum:format=unsigned", "-depth", "8", "rgba:-"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(hex);
    });
}

const ppm = Buffer.concat([Buffer.from("P6\n4 2\n255\n"), Buffer.from("ff000000ff000000ffffffff000000ff8000fe0180804080", "hex")]);
const yuv = [
    { sampling: "1x1", planes: ["4c961dff00975b5a", "542bff7f802a9495", "ff156b8080c9f49a"], rgba: "ff0000ff01ff00ff0000fffffffffeff010001fffe8000fffe017fff7f4080ff" },
    { sampling: "1x2", planes: ["4c961dff00975b5a", "6a2bca8a", "bf6faf8d"], rgba: "a52626ff7fbf00ff6000a1fffff2ffff590000ff80c001ff9e1fdfff6d4d6dff" },
    { sampling: "2x1", planes: ["4c961dff00975b5a", "5baa5e85", "8567b0c7"], rgba: "54550bff939d78ff052145ffddffffff440000ffe3786dffb72e53ffbe2564ff" },
    { sampling: "2x2", planes: ["4c961dff00975b5a", "5c98", "9b97"], rgba: "73450dffbb8a72ff3f082effffe6ffff270000ffbc8b73ff7d466cff7b4185ff" },
];
for (const retained of [false, true]) for (const interlace of ["plane", "partition"]) {
    it.each(yuv)(`reads and writes $sampling YUV ${interlace}, retained=${retained}`, async ({ sampling, planes, rgba }) => {
        const files = new Map<string, Uint8Array>([["/in.ppm", ppm], ["/out.yuv", Buffer.from("KEEP")]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const paths = interlace === "partition" ? ["/in.Y", "/in.U", "/in.V"] : ["/in.yuv"];
        for (const [i, path] of paths.entries()) files.set(path, Buffer.from(interlace === "partition" ? planes[i]! : planes.join(""), "hex"));
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const inputArgs = ["-size", "4x2", "-depth", "8", "-sampling-factor", sampling, "-interlace", interlace, "/in.yuv", "-colorspace", "sRGB", "+interlace", "rgba:-"];
        const input = retained ? await runMagickCli(inputArgs, { filesystem: fs, cwd: "/" }) : runMagickCliSync(inputArgs, files);
        expect(input).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(input.stdoutBytes!).toString("hex")).toBe(rgba);
        const outputArgs = ["/in.ppm", "-depth", "8", "-sampling-factor", sampling, "-interlace", interlace, "/out.yuv"];
        const output = retained ? await runMagickCli(outputArgs, { filesystem: fs, cwd: "/" }) : runMagickCliSync(outputArgs, files);
        expect(output).toMatchObject({ exitCode: 0, stderr: "" });
        const targets = interlace === "partition" ? ["/out.Y", "/out.U", "/out.V", "/out.yuv"] : ["/out.yuv"];
        for (const [i, target] of targets.entries()) {
            const bytes = retained ? await readFuseFile(fs, target) : files.get(target)!;
            expect(Buffer.from(bytes).toString("hex")).toBe(interlace === "partition" ? [...planes, Buffer.from("KEEP").toString("hex")][i] : planes.join(""));
        }
    });
}

for (const retained of [false, true]) {
    it(`reads packed 1x1 YUV with native unused chroma samples, retained=${retained}`, async () => {
        const bytes = Buffer.from("544cff962b1d15ff800080972a5bc95a", "hex");
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.yuv", bytes);
        const args = ["-size", "4x2", "-depth", "8", "-sampling-factor", "1x1", "/in.yuv", "-colorspace", "sRGB", "rgba:-"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, new Map([["/in.yuv", bytes]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("ff0000ff01ff00ff00a400ff4cff1dff010001fffe8000ff00e200ff00e100ff");
    });

    it.each(["missing", "short"])(`preserves destination for %s YUV partition, retained=${retained}`, async fault => {
        const files = new Map<string, Uint8Array>([["/in.Y", Buffer.alloc(8)], ["/in.U", Buffer.alloc(2)], ["/out", Buffer.from("KEEP")]]);
        if (fault === "short") files.set("/in.V", Buffer.alloc(1));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["-size", "4x2", "-depth", "8", "-interlace", "partition", "/in.yuv", "+interlace", "rgba:/out"];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(fault === "short" ? "unexpected end-of-file" : "unable to open image");
        expect(Buffer.from(retained ? await readFuseFile(fs, "/out") : files.get("/out")!).toString()).toBe("KEEP");
    });
}

for (const depth of [32, 64]) for (const interlace of ["none", "line", "plane"] as const) {
    it(`bounds partial integer RGB${depth} ${interlace} reads across frames`, () => {
        const width = 1501, height = 2, frame = Buffer.alloc(width * height * 3 * depth / 8, 255);
        const source = Buffer.concat([Buffer.from("PAD"), frame, frame]);
        const raw = rawRasterInput(width, height, depth, "lsb", source.length, 3, 3, interlace);
        const expected = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n65535\n`), Buffer.alloc(width * height * 6, depth === 64 ? 0 : 255)]);
        expect(raw.pages).toBe(2);
        for (let position = 0; position < raw.size; position += 4093) {
            const length = Math.min(4093, raw.size - position), steps = raw.read(position, length, 1);
            let next = steps.next();
            while (!next.done) {
                expect(next.value.length).toBeLessThanOrEqual(8192);
                next = steps.next(source.subarray(next.value.position, next.value.position + next.value.length));
            }
            expect(Buffer.from(next.value)).toEqual(expected.subarray(position, position + length));
        }
    });
}
