import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { encodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { encodeImage as encodeOutput, encodeStoredImage } from "./raw-output.js";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";
import { runConvertCli, runConvertCliSync } from "./index.js";

const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, index) => index * 37 % 256);
const input = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;

// Decode the DPX header and samples independently of the writer.
function samples(bytes: Uint8Array, depth = 8, little = false): number[] {
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe(little ? "XPDS" : "SDPX");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const offset = view.getUint32(4, little);
    expect(offset).toBeGreaterThanOrEqual(2048);
    expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe("V2.0");
    expect(view.getUint32(16, little)).toBe(bytes.length);
    expect(view.getUint16(768, little)).toBe(0);
    expect(view.getUint16(770, little)).toBe(1);
    const width = view.getUint32(772, little), height = view.getUint32(776, little);
    const channels = bytes[800] === 51 ? 4 : 3;
    expect([50, 51]).toContain(bytes[800]);
    expect(bytes[803]).toBe(depth);
    expect(view.getUint16(804, little)).toBe(depth === 10 || depth === 12 ? 1 : 0);
    expect(view.getUint16(806, little)).toBe(0);
    expect(view.getUint32(808, little)).toBe(offset);
    expect(view.getUint32(812, little)).toBe(0);
    const stride = depth === 10 ? Math.ceil(width * channels / 3) * 4 : width * channels * (depth === 8 ? 1 : 2);
    expect(bytes.length).toBe(offset + stride * height);
    const result: number[] = [];
    for (let y = 0; y < height; y++) for (let sample = 0; sample < width * channels; sample++) {
        const row = offset + y * stride;
        result.push(depth === 8 ? bytes[row + sample]! : depth === 10
            ? (view.getUint32(row + Math.floor(sample / 3) * 4, little) >>> (22 - sample % 3 * 10)) & 1023
            : view.getUint16(row + sample * 2, little) >>> (depth === 12 ? 4 : 0));
    }
    return result;
}

for (const retained of [false, true]) {
    for (const output of ["sample.dpx", "sample.DPX", "dpx:prefdpx", "DPX:prefdpx"]) {
        it(`writes DPX for ${output} (retained=${retained})`, async () => {
            const files = new Map([["chart.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const result = await runConvertCli(["chart.png", output], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = output.includes(":") ? "prefdpx" : output;
            expect(samples(retained ? await readFuseFile(fs, `/${path}`) : files.get(path)!)).toEqual([...pixels]);
            const names = retained ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(names.sort()).toEqual(["chart.png", path].sort());
        });
    }
    for (const depth of [8, 10, 12, 16]) for (const endian of ["MSB", "LSB"]) {
        it(`writes ${depth}-bit ${endian} DPX through -write (retained=${retained})`, async () => {
            const files = new Map([["chart.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const result = await runConvertCli(["chart.png", "-depth", String(depth), "-endian", endian, "-write", "dpx:out", "null:"], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(samples(retained ? await readFuseFile(fs, "/out") : files.get("out")!, depth, endian === "LSB")).toEqual([...pixels].map(value => Math.round(value * (2 ** depth - 1) / 255)));
        });
    }
    it(`preserves existing output on unsupported depth (retained=${retained})`, async () => {
        const sentinel = new TextEncoder().encode("keep"), files = new Map([["out", sentinel]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/out", sentinel);
        const result = await runConvertCli(["xc:red", "-depth", "32", "dpx:out"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("DPX depth");
        expect(retained ? await readFuseFile(fs, "/out") : files.get("out")).toEqual(sentinel);
        const names = retained ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) : [...files.keys()];
        expect(names).toEqual(["out"]);
    });
}

it("writes synchronous DPX stdout and separate scenes", () => {
    const files = new Map<string, Uint8Array>();
    const result = runConvertCliSync(["xc:red", "dpx:-"], files);
    expect(result.exitCode).toBe(0);
    expect(samples(result.stdoutBytes!, 16)).toEqual([65535, 0, 0]);
    expect(runConvertCliSync(["xc:red", "xc:blue", "out.dpx"], files).exitCode).toBe(0);
    expect([...files.keys()]).toEqual(["out-0.dpx", "out-1.dpx"]);
    expect(samples(files.get("out-0.dpx")!, 16)).toEqual([65535, 0, 0]);
    expect(samples(files.get("out-1.dpx")!, 16)).toEqual([0, 0, 65535]);
});

for (const alpha of [false, true]) for (const depth of [10, 12, 16]) {
    it(`preserves wide samples across DPX spans (alpha=${alpha}, depth=${depth})`, async () => {
        const data16 = Uint16Array.from({ length: 769 * 2 * 4 }, (_, index) => index * 173 % 65536);
        const image = { width: 769, height: 2, data: Uint8Array.from(data16, value => Math.round(value / 257)), data16, format: "png" as const, space: "srgb" as const, channels: 4 as const, depth: "ushort" as const, density: 72, hasAlpha: alpha };
        const options = { format: "dpx" as const, netpbmDepth: depth };
        const encoded = encodeOutput(image, options).data;
        expect(samples(encoded, depth)).toEqual([...data16].filter((_, index) => alpha || index % 4 !== 3).map(value => Math.round(value * (2 ** depth - 1) / 65535)));
        const bytes = new Uint8Array(data16.buffer), chunks: Uint8Array[] = [];
        for await (const chunk of encodeStoredImage({ ...image, position: 0, storedData16: { position: 0, length: data16.length } }, {
            allocate() { throw new Error("Unexpected allocation"); }, async write() { throw new Error("Unexpected write"); },
            async read(offset, length) { return bytes.subarray(offset, offset + length); }
        }, new AbortController().signal, options)) chunks.push(chunk);
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
    });
}

it("cancels buffered DPX encoding before replacing output", async () => {
    const files = new Map([["chart.png", input], ["out", input]]), controller = new AbortController();
    const reason = new Error("cancel DPX");
    registerInternalYieldCheckpoint(controller.signal, () => { controller.abort(reason); });
    expect(await runConvertCli(["chart.png", "dpx:out"], files, undefined, controller.signal)).toMatchObject({ exitCode: 1 });
    expect(files.get("out")).toBe(input);
    expect([...files.keys()]).toEqual(["chart.png", "out"]);
});
