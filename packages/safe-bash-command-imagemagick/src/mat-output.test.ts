import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { encodeImageSteps } from "./raw-output.js";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const pixels = Uint8Array.from({ length: 5 * 5 * 4 }, (_, i) => (i * 37 + Math.floor(i / 4)) % 256);
const input = encodeImage({ width: 5, height: 5, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// MATLAB level 5: little-endian miMATRIX with planar, column-major uint8 samples.
// ImageMagick 7.1.2-35 coders/mat.c writes class mxDOUBLE and drops alpha.
function checkMat(bytes: Uint8Array): void {
    expect(new TextDecoder().decode(bytes.subarray(0, 20))).toBe("MATLAB 5.0 MAT-file,");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect([...bytes.subarray(124, 128)]).toEqual([0, 1, 73, 77]);
    expect(view.getUint32(128, true)).toBe(14);
    expect(view.getUint32(132, true)).toBe(bytes.length - 136);
    expect([...new Uint32Array(bytes.slice(136, 160).buffer)]).toEqual([6, 8, 6, 0, 5, 12]);
    expect([...new Uint32Array(bytes.slice(160, 176).buffer)]).toEqual([5, 5, 3, 0]);
    expect([...bytes.subarray(176, 184)]).toEqual([1, 0, 1, 0, 77, 0, 0, 0]);
    expect(view.getUint32(184, true)).toBe(2);
    expect(view.getUint32(188, true)).toBe(75);
    const expected = [];
    for (let channel = 0; channel < 3; channel++) for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) expected.push(pixels[(y * 5 + x) * 4 + channel]);
    expect([...bytes.subarray(192, 267)]).toEqual(expected);
    expect([...bytes.subarray(267)]).toEqual([0, 0, 0, 0, 0]);
}

for (const stored of [false, true]) {
    for (const target of ["/sample.mat", "mat:/prefmat", "MAT:/prefmat", "mat:-"]) {
        it(`writes MAT via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkMat(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes MAT with -write and ignores raw depth/endian/interlace, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-depth", "16", "-endian", "LSB", "-interlace", "plane", "-write", "mat:/out", "null:"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkMat(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
    });
    it(`preserves existing output on pixel-cache refusal, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/chart.png", input);
        await writeFuseFile(fs, "/out.mat", original);
        const files = new Map([["/chart.png", input], ["/out.mat", original]]);
        const result = await runConvertCli(["-limit", "memory", "0", "-limit", "disk", "0", "/chart.png", "mat:/out.mat"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(stored ? await readFuseFile(fs, "/out.mat") : files.get("/out.mat")).toEqual(original);
    });
}

it("writes MAT through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "mat:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkMat(result.stdoutBytes!);
});


for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission without replacing the destination on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.mat", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused MAT`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "mat:/out.mat"], fs, cwd: "/", env: {},
            signal: controller.signal, stdin: (async function* () {})(),
            stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; },
            checkBudget() {
                if (publishing && ++checks === 3) {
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
            if (refusal === "output" && outputBytes > 192) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkMat(await readFuseFile(fs, "/out.mat"));
            expect(outputBytes).toBe(272);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.mat")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.mat"]);
    });
}

it("allows cancellation between buffered MAT pixel chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel MAT encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "mat" }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});

for (const gray of [false, true]) {
    it(`streams MAT across tile boundaries with gray=${gray}`, async () => {
        const width = 65, height = 67;
        const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 0 : (Math.floor(i / 4) * 13 + (gray ? 0 : i % 4 * 37)) % 256);
        const png = encodeImage({ width, height, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", png);
        const chunks: Uint8Array[] = [];
        const result = await runConvertCli(["/in.png", "mat:-"], { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.concat(chunks), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        const buffered = runConvertCliSync(["/in.png", "mat:-"], new Map([["/in.png", png]]));
        expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
        expect(bytes).toEqual(Buffer.from(buffered.stdoutBytes!));
        expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(16384);
        expect(view.getUint32(156, true)).toBe(gray ? 8 : 12);
        expect(view.getUint32(160, true)).toBe(height);
        expect(view.getUint32(164, true)).toBe(width);
        const headerSize = gray ? 184 : 192, expected = [];
        for (let channel = 0; channel < (gray ? 1 : 3); channel++) for (let x = 0; x < width; x++) for (let y = 0; y < height; y++) expected.push(data[(y * width + x) * 4 + channel]);
        expect([...bytes.subarray(headerSize, headerSize + expected.length)]).toEqual(expected);
        expect([...bytes.subarray(headerSize + expected.length)]).toEqual(Array((8 - expected.length % 8) % 8).fill(0));
        expect(view.getUint32(132, true)).toBe(bytes.length - 136);
    });
}
