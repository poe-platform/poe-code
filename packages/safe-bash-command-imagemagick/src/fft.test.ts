import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";
import cases from "./fft-cases.json" with { type: "json" };

// ImageMagick 6.9.12-98 Q16-HDRI with FFTW 3.3.10, recorded gray float32 MSB.
// Numerical transforms, not byte compatibility with no-FFTW IM7 builds.
for (const mode of ["sync", "map", "retained"] as const) {
    it.each(cases)(`${mode}: $name`, async ({ files: inputs, args, outputs }) => {
        const files = new Map<string, Uint8Array>(Object.entries(inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = mode === "sync" ? runMagickCliSync(args, files) : mode === "map"
            ? await runConvertCli(args, files) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const [path, hex] of Object.entries(outputs)) {
            const actual = Buffer.from(mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!);
            const expected = Buffer.from(hex, "hex");
            expect(actual.length).toBe(expected.length);
            if (path.endsWith(".meta")) expect(actual).toEqual(expected);
            else for (let offset = 0; offset < expected.length; offset += 4)
                expect(Math.abs(actual.readFloatBE(offset) - expected.readFloatBE(offset)), `sample ${offset / 4}`).toBeLessThan(1e-8);
        }
    });
}

it.each(["-fft", "+fft"])("%s still rejects an empty image stack", option => {
    expect(runMagickCliSync([option, "null:"], new Map())).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("no images found") });
});

// Independent direct DFT of authored RGB bytes, including the native edge
// extension to an even square. Exercise non-power-of-two Bluestein transforms.
it.each([[3, 2], [6, 6], [10, 7], [14, 14]])("matches direct DFT for %sx%s RGB", (width, height) => {
    const size = Math.ceil(Math.max(width, height) / 2) * 2;
    const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 71 + i * i * 13 + 19) % 256);
    const input = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]);
    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);
    const result = runMagickCliSync(["/in.ppm", "+fft", "-define", "quantum:format=floating-point", "-depth", "32", "-endian", "MSB", "rgb:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = Buffer.from(files.get("/out")!);
    expect(output.length).toBe(size * size * 3 * 4 * 2);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let channel = 0; channel < 3; channel++) {
        let real = 0, imaginary = 0;
        for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
            const value = pixels[(Math.min(v, height - 1) * width + Math.min(u, width - 1)) * 3 + channel]! / 255;
            const angle = -2 * Math.PI * ((x + size / 2) * u + (y + size / 2) * v) / size;
            real += value * Math.cos(angle); imaginary += value * Math.sin(angle);
        }
        const offset = ((y * size + x) * 3 + channel) * 4;
        expect(output.readFloatBE(offset)).toBeCloseTo(real / (size * size), 7);
        expect(output.readFloatBE(size * size * 12 + offset)).toBeCloseTo(imaginary / (size * size), 7);
    }
});

it("replaces the list with the first image's pair and honors normalization", () => {
    const result = runMagickCliSync(["-size", "4x4", "xc:white", "xc:black", "-define", "fourier:normalize=inverse", "+fft", "-format", "%wx%h:%[fx:mean];", "info:"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stdout: "4x4:1;4x4:0;", stderr: "" });
});

for (const retained of [false, true]) {
    it(`cancels Fourier work with a frozen clock (retained=${retained})`, async () => {
        const input = Buffer.concat([Buffer.from("P5\n64 64\n255\n"), Buffer.alloc(64 * 64, 127)]);
        const files = new Map<string, Uint8Array>([["/in.pgm", input], ["/out.raw", Buffer.from("KEEP")]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); return fs.destroy(); });
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        vi.stubGlobal("setImmediate", undefined);
        vi.spyOn(Date, "now").mockReturnValue(0);
        vi.spyOn(performance, "now").mockReturnValue(0);
        const controller = new AbortController(), reason = new Error("cancel Fourier");
        const timer = globalThis.setTimeout;
        let turns = 0, reserved = 0, enteredFourier = false;
        const memoryBudget = { reserve(bytes: number) { if (bytes === (64 * 12 + 4 * 128) * 8) enteredFourier = true; reserved += bytes; return () => { reserved -= bytes; }; } };
        vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => timer(() => {
            if ((!retained || enteredFourier) && ++turns === 40) controller.abort(reason);
            callback();
        }, ms)) as typeof setTimeout);
        const result = await runConvertCli(["/in.pgm", "+fft", "gray:/out.raw"], retained ? { filesystem: fs, cwd: "/", memoryBudget } : files, undefined, controller.signal)
            .catch(error => { expect(error).toBe(reason); return { exitCode: 1 }; });
        expect(controller.signal.aborted).toBe(true);
        expect(result.exitCode).not.toBe(0);
        expect(reserved).toBe(0);
        if (retained) expect(enteredFourier).toBe(true);
        expect(Buffer.from(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!).toString()).toBe("KEEP");
    });
}

it("transforms CMYK black as a frequency channel", () => {
    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(["-size", "4x4", "xc:black", "-colorspace", "CMYK", "+fft", "-channel", "K", "-separate", "-define", "quantum:format=floating-point", "-depth", "32", "-endian", "MSB", "gray:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = Buffer.from(files.get("/out")!);
    expect(output.length).toBe(128);
    for (let i = 0; i < 32; i++) expect(output.readFloatBE(i * 4)).toBe(i === 10 ? 1 : 0);
});

it("admits FFT workspace before allocating it and preserves the destination on rejection", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let rejected = false;
    const result = await runMagickCli(["-size", "6x6", "xc:white", "+fft", "gray:/out"], {
        filesystem: fs, cwd: "/", memoryBudget: { reserve(bytes: number) {
            if (bytes === (6 * 12 + 4 * 16) * 8) { rejected = true; throw new Error("FFT workspace budget"); }
            return () => {};
        } }
    });
    expect(rejected).toBe(true);
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("FFT workspace budget") });
    expect(Buffer.from(await readFuseFile(fs, "/out")).toString()).toBe("KEEP");
});

it.each(["sync", "retained"])("%s enforces the two-plane list resource limit", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-limit", "list-length", "1", "-size", "4x4", "xc:white", "+fft", "null:"];
    const result = mode === "sync" ? runMagickCliSync(args, new Map()) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("list-length resource limit exceeded") });
});
