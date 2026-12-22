import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";

const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, index) => index * 37 % 256);
const input = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;

// Read the directory and planar RLE independently of our encoders.
function pages(bytes: Uint8Array): number[][] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(987654321);
    const offsets: number[] = [];
    for (let index = 0; index < 1024; index++) {
        const offset = view.getUint32(4 + index * 4, true);
        if (!offset) {
            expect([...bytes.subarray(4 + index * 4, 4100)].every(byte => byte === 0)).toBe(true);
            break;
        }
        expect(offset).toBeGreaterThan(offsets.at(-1) ?? 4099);
        expect(offset).toBeLessThan(bytes.length);
        offsets.push(offset);
    }
    expect(offsets[0]).toBe(4100);
    return offsets.map((offset, index) => {
        const page = bytes.subarray(offset, offsets[index + 1] ?? bytes.length);
        expect([...page.subarray(0, 4)]).toEqual([10, 5, 1, 8]);
        const header = new DataView(page.buffer, page.byteOffset, page.byteLength);
        const width = header.getUint16(8, true) + 1, height = header.getUint16(10, true) + 1;
        const stride = header.getUint16(66, true);
        const channels = page[65]!;
        expect([3, 4]).toContain(channels);
        expect(stride % 2).toBe(0);
        expect(stride).toBeGreaterThanOrEqual(width);
        const samples: number[] = [];
        for (let position = 128; position < page.length;) {
            const value = page[position++]!;
            if (value >= 192) samples.push(...Array<number>(value & 63).fill(page[position++]!));
            else samples.push(value);
        }
        expect(samples).toHaveLength(stride * height * channels);
        const pixels: number[] = [];
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < channels; channel++)
            pixels.push(samples[(y * channels + channel) * stride + x]!);
        return pixels;
    });
}

for (const retained of [false, true]) {
    for (const output of ["sample.dcx", "sample.DCX", "dcx:prefdcx", "DCX:prefdcx"]) {
        it(`selects DCX for ${output} (retained=${retained})`, async () => {
            const files = new Map([["chart.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const result = await runConvertCli(["chart.png", output], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = output.includes(":") ? "prefdcx" : output;
            expect(pages(retained ? await readFuseFile(fs, `/${path}`) : files.get(path)!)).toEqual([[...pixels]]);
            const names = retained ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(names.sort()).toEqual(["chart.png", path].sort());
        });
    }
    for (const write of [false, true]) {
        it(`adjoins differently sized DCX pages (retained=${retained}, write=${write})`, async () => {
            const files = new Map([["chart.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const result = await runConvertCli(["chart.png", "xc:blue", ...(write ? ["-write", "dcx:out", "null:"] : ["dcx:out"])], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(pages(retained ? await readFuseFile(fs, "/out") : files.get("out")!)).toEqual([[...pixels], [0, 0, 255]]);
        });
    }
    it(`preserves existing output on invalid PCX dimensions (retained=${retained})`, async () => {
        const sentinel = new TextEncoder().encode("keep"), files = new Map([["out", sentinel]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out", sentinel);
        const result = await runConvertCli(["-size", "65535x1", "xc:red", "dcx:out"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("PCX dimensions");
        expect(retained ? await readFuseFile(fs, "/out") : files.get("out")).toEqual(sentinel);
    });
}

it("supports synchronous DCX stdout and separate DCX scene files", () => {
    const files = new Map<string, Uint8Array>();
    const result = runConvertCliSync(["xc:red", "xc:blue", "dcx:-"], files);
    expect(result.exitCode).toBe(0);
    expect(pages(result.stdoutBytes!)).toEqual([[255, 0, 0], [0, 0, 255]]);
    expect(runConvertCliSync(["xc:red", "xc:blue", "+adjoin", "out.dcx"], files).exitCode).toBe(0);
    expect([...files.keys()]).toEqual(["out-0.dcx", "out-1.dcx"]);
    expect(pages(files.get("out-0.dcx")!)).toEqual([[255, 0, 0]]);
    expect(pages(files.get("out-1.dcx")!)).toEqual([[0, 0, 255]]);
});

it("rejects a DCX directory without space for its terminator", () => {
    const files = new Map<string, Uint8Array>();
    const result = runConvertCliSync(["xc:red", "-duplicate", "1023", "out.dcx"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("1023 pages");
    expect(files.size).toBe(0);
});
