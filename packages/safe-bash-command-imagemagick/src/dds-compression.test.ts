import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { ImageByteStorage } from "@poe-code/image-ast/portable";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import { encodeImage, encodeImageSteps, encodeStoredImage } from "./raw-output.js";
import controls from "./fixtures/dds-compression.json" with { type: "json" };

// ImageMagick 7.1.2-35: pam:- -define dds:compression=dxt1 (or dxt5) dds:-.
// The controls retain the first 4x4 block, excluding native mipmaps.
function decodeBlock(block: Buffer, alpha: boolean): number[] {
    const offset = alpha ? 8 : 0;
    const endpoints = [block.readUInt16LE(offset), block.readUInt16LE(offset + 2)];
    const colors = endpoints.map(value => [Math.round((value >>> 11) * 255 / 31), Math.round(((value >>> 5) & 63) * 255 / 63), Math.round((value & 31) * 255 / 31)]);
    colors.push(colors[0]!.map((value, c) => Math.floor((2 * value + colors[1]![c]!) / 3)));
    colors.push(colors[0]!.map((value, c) => Math.floor((value + 2 * colors[1]![c]!) / 3)));
    const alphas = alpha ? [block[0]!, block[1]!] : [255];
    if (alpha) {
        const steps = alphas[0]! > alphas[1]! ? 7 : 5;
        for (let i = 1; i < steps; i++) alphas.push(Math.floor(((steps - i) * alphas[0]! + i * alphas[1]!) / steps));
        if (steps === 5) alphas.push(0, 255);
    }
    const indices = block.readUInt32LE(offset + 4);
    const alphaIndices = alpha ? block.readUIntLE(2, 6) : 0;
    return Array.from({ length: 16 }, (_, i) => [...colors[(indices >>> (i * 2)) & 3]!, alphas[alpha ? Math.floor(alphaIndices / 2 ** (i * 3)) & 7 : 0]!]).flat();
}

for (const mode of ["sync", "map", "fs"] as const) for (const compression of ["none", "dxt1", "dxt5"] as const) {
    it(`honors DDS ${compression} through ${mode}`, async () => {
        const fixture = controls.solid;
        const input = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 4\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), Buffer.from(fixture.pixels, "hex")]);
        const files = new Map([["/in.pam", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const args = ["/in.pam", "-define", `dds:compression=${compression}`, "dds:/out.raw"];
        const result = mode === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, mode === "map" ? files : { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(mode === "fs" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!);
        expect(bytes.readUInt32LE(12)).toBe(4);
        expect(bytes.readUInt32LE(16)).toBe(4);
        expect(bytes.subarray(84, 88).toString()).toBe(compression === "none" ? "\0\0\0\0" : compression.toUpperCase());
        expect(bytes.length).toBe(128 + (compression === "none" ? 64 : compression === "dxt1" ? 8 : 16));
        if (compression !== "none") {
            expect(bytes.readUInt32LE(8) & 0x80000).toBe(0x80000);
            expect(bytes.readUInt32LE(20)).toBe(bytes.length - 128);
            expect(bytes.readUInt32LE(80)).toBe(4);
            const decoded = decodeBlock(bytes.subarray(128), compression === "dxt5");
            const native = decodeBlock(Buffer.from(fixture.blocks[compression], "hex"), compression === "dxt5");
            decoded.forEach((value, i) => expect(Math.abs(value - native[i]!)).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 8));
        }
    });
}

for (const kind of ["rgb", "alpha"] as const) for (const compression of ["dxt1", "dxt5"] as const) {
    it(`independently decodes ${kind} ${compression} within native error`, () => {
        const fixture = controls[kind], pixels = Buffer.from(fixture.pixels, "hex");
        const input = Buffer.concat([Buffer.from(`P7\nWIDTH 4\nHEIGHT 4\nDEPTH ${fixture.channels}\nMAXVAL 255\nTUPLTYPE ${kind === "alpha" ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`), pixels]);
        const result = runMagickCliSync(["/in.pam", "-define", `dds:compression=${compression}`, "dds:-"], new Map([["/in.pam", input]]));
        expect(result.exitCode).toBe(0);
        expect(Buffer.from(result.stdoutBytes!).subarray(84, 88).toString()).toBe(compression.toUpperCase());
        const decoded = decodeBlock(Buffer.from(result.stdoutBytes!).subarray(128), compression === "dxt5");
        const native = decodeBlock(Buffer.from(fixture.blocks[compression], "hex"), compression === "dxt5");
        let error = 0, nativeError = 0;
        decoded.forEach((value, i) => {
            const channel = i % 4, pixel = Math.floor(i / 4);
            if (channel === 3) expect(Math.abs(value - (compression === "dxt5" && kind === "alpha" ? pixels[pixel * 4 + 3]! : 255))).toBeLessThanOrEqual(14);
            else {
                const source = pixels[pixel * fixture.channels + channel]!;
                error += (value - source) ** 2;
                nativeError += (native[i]! - source) ** 2;
            }
        });
        expect(Math.sqrt(error / 48)).toBeLessThanOrEqual(Math.sqrt(nativeError / 48) + 8);
    });
}

for (const compression of ["dxt1", "dxt5"] as const) {
    it(`preserves block order and partial edges with bounded ${compression} storage reads`, async () => {
        const width = 259, height = 7;
        const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
            const pixel = Math.floor(i / 4), x = pixel % width, y = Math.floor(pixel / width);
            return [Math.floor(x / 4) * 47 % 256, Math.floor(y / 4) * 101, 141, (x * 17 + y * 31) % 256][i % 4]!;
        });
        const image = { width, height, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
        const options = { format: "dds", rawDefines: { "dds:compression": compression } } as const;
        const buffered = encodeImage(image, options).data, chunks: Uint8Array[] = [];
        let live = 0, peak = 0, largestRead = 0;
        const storage: ImageByteStorage & { memoryBudget: NonNullable<CommandContext["memoryBudget"]> } = {
            allocate() { throw new Error("Unexpected allocation"); }, async write() { throw new Error("Unexpected write"); },
            async read(offset, length) { largestRead = Math.max(largestRead, length); return data.slice(offset - 13, offset - 13 + length); },
            memoryBudget: { reserve(bytes: number) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
        };
        const stream = encodeStoredImage({ ...image, position: 13 }, storage, new AbortController().signal, options);
        let next = await stream.next();
        while (!next.done) { chunks.push(next.value); next = await stream.next(); }
        expect(next.value?.size).toBe(buffered.length);
        const bytes = Buffer.concat(chunks), blockBytes = compression === "dxt1" ? 8 : 16;
        expect(bytes).toEqual(Buffer.from(buffered));
        expect(bytes.length).toBe(128 + Math.ceil(width / 4) * Math.ceil(height / 4) * blockBytes);
        expect(largestRead).toBeLessThanOrEqual(512);
        expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(512);
        expect(peak).toBeGreaterThan(0);
        expect(peak).toBeLessThanOrEqual(8192);
        expect(live).toBe(0);
        for (let y = 0, block = 0; y < height; y += 4) for (let x = 0; x < width; x += 4, block++) {
            const decoded = decodeBlock(bytes.subarray(128 + block * blockBytes), compression === "dxt5");
            for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
                const source = (Math.min(y + row, height - 1) * width + Math.min(x + col, width - 1)) * 4;
                for (let c = 0; c < 4; c++) expect(Math.abs(decoded[(row * 4 + col) * 4 + c]! - (c === 3 && compression === "dxt1" ? 255 : data[source + c]!))).toBeLessThanOrEqual(c === 3 ? 18 : 5);
            }
        }
    });
}

it.each([false, true])("snapshots and clears explicit DDS compression with -write (stored=%s)", async stored => {
    const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "4x4", "xc:red", "-define", "dds:compression=DXT5", "-write", "/compressed.dds", "+define", "dds:compression", "/plain.dds"];
    const result = stored ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [path, fourcc, size] of [["/compressed.dds", "DXT5", 144], ["/plain.dds", "\0\0\0\0", 192]] as const) {
        const bytes = Buffer.from(stored ? await readFuseFile(fs, path) : files.get(path)!);
        expect(bytes.subarray(84, 88).toString()).toBe(fourcc);
        expect(bytes.length).toBe(size);
    }
});

it.each(["dxt1", "dxt5"] as const)("compresses each requested mip level as %s", async compression => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "8x8", "xc:#163d8d80", "-define", "dds:mipmaps=2", "-define", `dds:compression=${compression}`, "dds:-"];
    const buffered = runMagickCliSync(args, new Map());
    const stored = await runMagickCli(args, { filesystem: fs, cwd: "/" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(stored).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = Buffer.from(buffered.stdoutBytes!), blockBytes = compression === "dxt1" ? 8 : 16;
    expect(stored.stdoutBytes).toEqual(buffered.stdoutBytes);
    expect(bytes.readUInt32LE(28)).toBe(3);
    expect(bytes.readUInt32LE(20)).toBe(4 * blockBytes); // Base surface only.
    expect(bytes.length).toBe(128 + 6 * blockBytes); // 8x8, 4x4, 2x2.
    for (let offset = 128; offset < bytes.length; offset += blockBytes) {
        const pixels = decodeBlock(bytes.subarray(offset), compression === "dxt5");
        pixels.forEach((value, i) => expect(Math.abs(value - [22, 61, 141, compression === "dxt5" ? 128 : 255][i % 4]!)).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 5));
    }
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission during DDS encoding without partial publication`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.dds", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused DDS`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: createCommandArguments(["-size", "129x9", "xc:#12345678", "-define", "dds:compression=dxt5", "dds:/out.dds"]).args, fs, cwd: "/", env: {},
            signal: controller.signal, stdin: (async function* () {})(),
            stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; },
            checkBudget() {
                if (publishing && ++checks === 8) {
                    if (refusal === "cpu") throw sentinel;
                    if (refusal === "cancel") controller.abort(sentinel);
                }
            },
            memoryBudget: { reserve(bytes) {
                if (publishing && refusal === "memory") throw sentinel;
                live += bytes;
                return () => { live -= bytes; };
            } },
        };
        bindFileOutputBudget(context, sink => ({ async write(bytes) {
            outputBytes += bytes.length;
            if (refusal === "output" && outputBytes > 128) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            expect(outputBytes).toBe(128 + 33 * 3 * 16);
            expect((await readFuseFile(fs, "/out.dds")).length).toBe(outputBytes);
            expect(checks).toBeGreaterThan(8);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.dds")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out.dds"]);
    });
}

it("allows cancellation between buffered DDS block groups", async () => {
    const controller = new AbortController(), reason = new Error("cancel DDS encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 8) controller.abort(reason); });
    const image = { width: 257, height: 5, data: new Uint8Array(257 * 5 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "dds", rawDefines: { "dds:compression": "dxt5" } }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(8);
});
