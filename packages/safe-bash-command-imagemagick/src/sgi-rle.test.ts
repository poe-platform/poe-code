import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { encodeSgiImageSteps, encodeSgiFromStorage } from "./sgi-output.js";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./fixtures/sgi-rle.json" with { type: "json" };

// Independent packet and row-table decoder; references recorded with ImageMagick 7.1.2-35 Q16-HDRI.
function decodeSgi(bytes: Uint8Array): Uint8Array | Uint16Array {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint16(0)).toBe(474);
    const sampleBytes = bytes[3]!;
    expect([1, 2]).toContain(sampleBytes);
    const width = view.getUint16(6), height = view.getUint16(8), channels = view.getUint16(10);
    const pixels = sampleBytes === 1 ? new Uint8Array(width * height * 4).fill(255) : new Uint16Array(width * height * 4).fill(65535);
    const ranges: number[][] = [];
    for (let channel = 0; channel < channels; channel++) for (let row = 0; row < height; row++) {
        const index = channel * height + row;
        const samples: number[] = [];
        if (bytes[2] === 1) {
            let position = view.getUint32(512 + index * 4);
            const end = position + view.getUint32(512 + (channels * height + index) * 4);
            expect(position).toBeGreaterThanOrEqual(512 + channels * height * 8);
            expect(end).toBeLessThanOrEqual(bytes.length);
            ranges.push([position, end]);
            while (position < end) {
                const packet = sampleBytes === 1 ? view.getUint8(position) : view.getUint16(position), count = packet & 127;
                position += sampleBytes;
                if (!count) { expect(position).toBe(end); break; }
                if (packet & 128) for (let i = 0; i < count; i++) {
                    samples.push(sampleBytes === 1 ? view.getUint8(position) : view.getUint16(position));
                    position += sampleBytes;
                } else {
                    const sample = sampleBytes === 1 ? view.getUint8(position) : view.getUint16(position);
                    position += sampleBytes;
                    samples.push(...Array<number>(count).fill(sample));
                }
            }
            expect(position).toBe(end);
            expect(bytes[end - 1]).toBe(0);
        } else {
            expect(bytes[2]).toBe(0);
            for (let x = 0; x < width; x++) {
                const position = 512 + (index * width + x) * sampleBytes;
                samples.push(sampleBytes === 1 ? view.getUint8(position) : view.getUint16(position));
            }
        }
        expect(samples).toHaveLength(width);
        for (let x = 0; x < width; x++) {
            const pixel = ((height - row - 1) * width + x) * 4;
            if (channels === 1) pixels.fill(samples[x]!, pixel, pixel + 3);
            else pixels[pixel + channel] = samples[x]!;
        }
    }
    if (ranges.length) {
        ranges.sort((a, b) => a[0]! - b[0]!);
        expect(ranges[0]![0]).toBe(512 + channels * height * 8);
        for (let i = 1; i < ranges.length; i++) expect(ranges[i]![0]).toBe(ranges[i - 1]![1]);
        expect(ranges.at(-1)![1]).toBe(bytes.length);
    }
    return pixels;
}

const expected = Uint8Array.from(Buffer.from(fixture.rgba16, "hex").filter((_, i) => i % 2 === 0));
it("independently decodes the recorded native SGI RLE reference", () => {
    expect(decodeSgi(Buffer.from(fixture.sgi, "hex"))).toEqual(expected);
});

for (const mode of ["sync", "buffered", "retained"] as const) {
    it(`honors SGI RLE, None and +compress through ${mode} output and -write`, async () => {
        const input = Buffer.from(fixture.input, "hex"), files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        const args = ["/in.pam", "-depth", "8", "-compress", "RLE", "-write", "sgi:/rle.sgi", "-compress", "None", "-write", "sgi:/none.sgi", "-compress", "RLE", "+compress", "sgi:/reset.sgi"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/rle.sgi", "/none.sgi", "/reset.sgi"]) {
            const bytes = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
            expect(bytes[2], path).toBe(path === "/rle.sgi" ? 1 : 0);
            expect(decodeSgi(bytes)).toEqual(expected);
        }
        const finalArgs = ["/in.pam", "-depth", "8", "-compress", "RLE", "sgi:/out.raw"];
        const final = mode === "sync" ? runMagickCliSync(finalArgs, files) : await runMagickCli(finalArgs, mode === "retained" ? { filesystem, cwd: "/" } : files);
        expect(final).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = mode === "retained" ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
        expect(bytes[2]).toBe(1);
        expect(decodeSgi(bytes)).toEqual(expected);
    });
}

for (const depth of [8, 16]) {
    it(`preserves ${depth}-bit RGBA runs and literals across packet and storage boundaries`, async () => {
        const width = 4355, height = 2;
        const values = Uint16Array.from({ length: width * height * 4 }, (_, i) => i < 512 * 4 ? (i % 4) * 12345 : (i * 719) % 65536);
        const data = Uint8Array.from(values, value => Math.round(value / 257));
        const image = { width, height, data, data16: values, format: "png", space: "srgb", channels: 4, depth: "ushort", density: 72, hasAlpha: true } as const;
        const buffered = await drainCooperativeSteps(encodeSgiImageSteps(image, depth, true), new AbortController().signal);
        expect(buffered[2]).toBe(1);
        expect(decodeSgi(buffered)).toEqual(depth === 8 ? data : values);
        const reads: number[] = [], chunks: Uint8Array[] = [], release = vi.fn();
        const bytes = new Uint8Array(values.buffer), position = 73;
        const stored = encodeSgiFromStorage({ ...image, position: 0, storedData16: { position, length: bytes.length } }, {
            allocate() { throw new Error("Unexpected allocation"); },
            async write() { throw new Error("Unexpected write"); },
            async read(offset, length) {
                reads.push(length);
                expect(length).toBeLessThanOrEqual(32768);
                expect(offset).toBeGreaterThanOrEqual(position);
                return bytes.subarray(offset - position, offset - position + length);
            },
            memoryBudget: { reserve: () => release }
        }, new AbortController().signal, depth, true);
        for await (const chunk of stored) {
            expect(chunk.length).toBeLessThanOrEqual(16384);
            chunks.push(chunk.slice());
        }
        expect(reads.length).toBeGreaterThan(8);
        expect(release).toHaveBeenCalledOnce();
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));
    });
}

it.each(["counting", "writing"])("cancels retained RLE while %s packets and releases its memory", async phase => {
    const controller = new AbortController(), reason = new Error("cancel SGI RLE"), release = vi.fn();
    let reads = 0, outputs = 0;
    const image = { width: 4097, height: 1, position: 0, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    const encoder = encodeSgiFromStorage(image, {
        allocate() { throw new Error("Unexpected allocation"); },
        async write() { throw new Error("Unexpected write"); },
        async read(_position, length) {
            reads++;
            if ((phase === "counting" && reads === 2) || (phase === "writing" && outputs >= 2)) controller.abort(reason);
            return new Uint8Array(length);
        },
        memoryBudget: { reserve: () => release }
    }, controller.signal, 8, true);
    await expect((async () => { for await (const ignoredChunk of encoder) outputs++; })()).rejects.toBe(reason);
    expect(reads).toBe(phase === "counting" ? 2 : 9);
    expect(outputs).toBe(phase === "counting" ? 1 : 2);
    expect(release).toHaveBeenCalledOnce();
});

it("honors buffered RLE cancellation during its size pass", async () => {
    const controller = new AbortController(), reason = new Error("cancel RLE count");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 1, data: new Uint8Array(4097 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeSgiImageSteps(image, 8, true), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});

it("stops SGI RLE output when the caller's byte budget refuses row tables", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    let written = 0;
    const result = await runMagickCli(["-size", "4x2", "xc:red", "-depth", "8", "-compress", "RLE", "sgi:-"], {
        filesystem, cwd: "/", stdout: { async write(bytes) {
            if (written + bytes.length > 512) throw new Error("output byte limit");
            written += bytes.length;
        } }
    });
    expect(result).toMatchObject({ exitCode: 1, stderr: "magick: output byte limit\n" });
    expect(written).toBe(512);
});

it("rejects SGI RLE pixels before output when image limits are exceeded", async () => {
    const files = new Map<string, Uint8Array>();
    const result = await runMagickCli(["-limit", "width", "2", "-size", "3x2", "xc:red", "-depth", "8", "-compress", "RLE", "/out.sgi"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("width resource limit");
    expect(files.has("/out.sgi")).toBe(false);
});

it("checks retained RLE scratch memory before reading or yielding bytes", async () => {
    const reason = new Error("RLE memory limit"), read = vi.fn(), chunks: Uint8Array[] = [];
    const image = { width: 1, height: 65535, position: 0, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    const encoder = encodeSgiFromStorage(image, {
        allocate() { throw new Error("Unexpected allocation"); },
        async write() { throw new Error("Unexpected write"); }, read,
        memoryBudget: { reserve(bytes) { expect(bytes).toBeGreaterThanOrEqual(65535 * 4 * 8); throw reason; } }
    }, new AbortController().signal, 8, true);
    await expect((async () => { for await (const chunk of encoder) chunks.push(chunk); })()).rejects.toBe(reason);
    expect(chunks).toEqual([]);
    expect(read).not.toHaveBeenCalled();
});

it.each(["sync", "retained"])("preserves single-plane gray RLE through %s output", async mode => {
    const input = Buffer.from(fixture.gray.input, "hex"), files = new Map<string, Uint8Array>([["/in.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const args = ["/in.pam", "-depth", "8", "-compress", "RLE", "sgi:/out.sgi"];
    const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = mode === "sync" ? files.get("/out.sgi")! : await readFuseFile(filesystem, "/out.sgi");
    expect(bytes[2]).toBe(1);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint16(10)).toBe(1);
    const pixels = Uint8Array.from(Buffer.from(fixture.gray.rgba16, "hex").filter((_, i) => i % 2 === 0));
    expect(decodeSgi(Buffer.from(fixture.gray.sgi, "hex"))).toEqual(pixels);
    expect(decodeSgi(bytes)).toEqual(pixels);
});
