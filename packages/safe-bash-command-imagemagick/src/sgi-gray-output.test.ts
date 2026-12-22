import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { ImageByteStorage, StoredRgbaImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import { encodeSgiFromStorage } from "./sgi-output.js";
import fixtures from "./fixtures/sgi-gray-output.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35/36 Q16-HDRI: verbatim SGI and decoded RGBA16 MSB.
for (const mode of ["sync", "buffered", "retained"] as const) {
    for (const fixture of fixtures) it(`preserves SGI planes and pixels for ${fixture.name} (${mode})`, async () => {
        const input = Buffer.from(fixture.input, "hex"), files = new Map<string, Uint8Array>([["/in.pam", input]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const args = ["/in.pam", "-depth", "8", "-compress", "None", "sgi:/out.raw"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = mode === "retained" ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
        expect(Buffer.from(bytes)).toEqual(Buffer.concat([Buffer.from(fixture.header, "hex"), Buffer.alloc(492), Buffer.from(fixture.raster, "hex")]));
        const decoded = runMagickCliSync(["sgi:/out.raw", "-depth", "16", "-endian", "MSB", "rgba:-"], new Map([["/out.raw", bytes]]));
        expect(decoded).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(decoded.stdoutBytes!).toString("hex")).toBe(fixture.rgba16);
    });

    it(`preserves existing SGI output on pixel-limit refusal (${mode})`, async () => {
        const input = Buffer.from(fixtures[0]!.input, "hex"), original = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.sgi", original]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["-limit", "area", "5", "-limit", "disk", "0", "/in.pam", "/out.sgi"];
        const result = mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("resource limit");
        expect(mode === "retained" ? await readFuseFile(fs, "/out.sgi") : files.get("/out.sgi")).toEqual(original);
    });
}

for (const control of ["gray", "last-pixel-color", "cancel", "truncated"] as const) {
    it(`bounds SGI grayscale detection and plane reads (${control})`, async () => {
        const width = 4097, height = 2, position = 17;
        const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) % 251);
        if (control === "last-pixel-color") pixels[pixels.length - 2] = 255;
        const image: StoredRgbaImage = { width, height, position, format: "raw", space: "srgb", channels: 3, hasAlpha: false, density: 72, depth: "uchar" };
        const controller = new AbortController(), reason = new Error("cancel SGI scan");
        let reads = 0;
        const storage: ImageByteStorage = {
            allocate: vi.fn(() => { throw new Error("unexpected allocation"); }),
            write: vi.fn(async () => { throw new Error("unexpected write"); }),
            async read(offset, length, options) {
                expect(options?.signal).toBe(controller.signal);
                expect(length).toBeLessThanOrEqual(16384);
                expect(Math.floor((offset - position) / (width * 4))).toBe(Math.floor((offset - position + length - 1) / (width * 4)));
                if (++reads === 2 && control === "cancel") controller.abort(reason);
                return pixels.subarray(offset - position, offset - position + length - (control === "truncated" ? 1 : 0));
            }
        };
        const stream = encodeSgiFromStorage(image, storage, controller.signal);
        if (control === "cancel") {
            await expect(stream.next()).rejects.toBe(reason);
            expect(reads).toBe(2);
        } else if (control === "truncated") {
            await expect(stream.next()).rejects.toThrow("Truncated SGI pixel storage");
        } else {
            const chunks: Uint8Array[] = [];
            for await (const chunk of stream) {
                expect(chunk.length).toBeLessThanOrEqual(4096);
                chunks.push(chunk);
            }
            const channels = control === "gray" ? 1 : 3, bytes = Buffer.concat(chunks);
            expect(bytes.readUInt16BE(4)).toBe(channels === 1 ? 2 : 3);
            expect(bytes.readUInt16BE(10)).toBe(channels);
            expect(bytes.length).toBe(512 + width * height * channels);
            for (let channel = 0; channel < channels; channel++) for (let y = 0; y < height; y++) {
                const expected = Uint8Array.from({ length: width }, (_, x) => pixels[((height - 1 - y) * width + x) * 4 + channel]!);
                expect(bytes.subarray(512 + (channel * height + y) * width, 512 + (channel * height + y + 1) * width)).toEqual(Buffer.from(expected));
            }
        }
    });
}

it("preserves SGI output when the input byte limit is exceeded", async () => {
    const input = Buffer.from(fixtures[0]!.input, "hex"), original = new TextEncoder().encode("KEEP");
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", input);
    await writeFuseFile(fs, "/out.sgi", original);
    await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute({
        command: "magick", args: ["/in.pam", "/out.sgi"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write() {} }
    })).rejects.toThrow("input byte limit");
    expect(await readFuseFile(fs, "/out.sgi")).toEqual(original);
});
