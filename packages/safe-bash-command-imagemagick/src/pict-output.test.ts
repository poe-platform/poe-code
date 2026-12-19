import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { encodeImageSteps } from "./raw-output.js";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => (i * 37 + Math.floor(i / 4)) % 256);
const input = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// Read PICT v2 opcodes and PackBits independently of the encoder.
function checkPict(bytes: Uint8Array, width = 17, height = 11, expected = pixels): void {
    expect(bytes.subarray(0, 512).every(byte => byte === 0)).toBe(true);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 514;
    const word = () => { const value = view.getUint16(at); at += 2; return value; };
    const rect = () => [word(), word(), word(), word()];
    expect(rect()).toEqual([0, 0, height, width]);
    expect(word()).toBe(0x11); expect(word()).toBe(0x02ff);
    let decoded: Uint8Array | undefined;
    while (at < bytes.length) {
        if (at % 2) at++;
        const opcode = word();
        if (opcode === 0xff) break;
        if (opcode === 0x0c00) { at += 24; continue; }
        if (opcode === 1) { const length = word(); at += length - 2; continue; }
        expect(opcode).toBe(0x9a);
        at += 4;
        const rowBytes = word() & 0x7fff;
        expect(rect()).toEqual([0, 0, height, width]);
        expect(word()).toBe(0); expect(word()).toBe(4);
        at += 12;
        expect(word()).toBe(16); expect(word()).toBe(32);
        const channels = word();
        expect([3, 4]).toContain(channels); expect(word()).toBe(8);
        at += 12;
        expect(rect()).toEqual([0, 0, height, width]);
        expect(rect()).toEqual([0, 0, height, width]);
        word();
        decoded = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
            const samples: number[] = [];
            if (rowBytes < 8) { samples.push(...bytes.subarray(at, at + rowBytes)); at += rowBytes; }
            else {
                const length = rowBytes > 250 ? word() : bytes[at++]!;
                const end = at + length;
                while (at < end) {
                    const count = bytes[at++]!;
                    if (count < 128) { samples.push(...bytes.subarray(at, at + count + 1)); at += count + 1; }
                    else if (count > 128) samples.push(...Array<number>(257 - count).fill(bytes[at++]!));
                }
                expect(at).toBe(end);
            }
            expect(samples.length).toBe(width * channels);
            for (let x = 0; x < width; x++) {
                const offset = (y * width + x) * 4, first = channels === 4 ? width : 0;
                decoded.set([samples[first + x]!, samples[first + width + x]!, samples[first + 2 * width + x]!, channels === 4 ? samples[x]! : 255], offset);
            }
        }
    }
    expect(at).toBe(bytes.length);
    expect(decoded).toEqual(expected);
}

for (const stored of [false, true]) {
    for (const target of ["/sample.pict", "/sample.pct", "pict:/prefpict", "pct:/prefpct", "PCT:/prefpct", "pict:-"]) {
        it(`writes PICT via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkPict(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes PICT with -write and ignores raw depth/endian/interlace, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-depth", "16", "-endian", "LSB", "-interlace", "plane", "-write", "pict:/out", "null:"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkPict(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
    });
    it(`preserves existing output on pixel-cache refusal, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/chart.png", input);
        await writeFuseFile(fs, "/out.pict", original);
        const files = new Map([["/chart.png", input], ["/out.pict", original]]);
        const result = await runConvertCli(["-limit", "memory", "0", "-limit", "disk", "0", "/chart.png", "pict:/out.pict"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(stored ? await readFuseFile(fs, "/out.pict") : files.get("/out.pict")).toEqual(original);
    });
}

it("writes PICT through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "pict:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkPict(result.stdoutBytes!);
});

for (const width of [1, 2, 62, 63, 8191]) {
    it(`streams PICT rows at width ${width}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const args = ["-size", `${width}x2`, "xc:#123456", "pict:-"];
        const buffered = runConvertCliSync(args, new Map());
        const chunks: Uint8Array[] = [];
        const retained = await runConvertCli(args, { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
        expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
        expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
        expect(chunks.length).toBeGreaterThan(2);
        expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThan(34000);
        const bytes = Buffer.concat(chunks);
        expect(bytes).toEqual(Buffer.from(buffered.stdoutBytes!));
        checkPict(bytes, width, 2, Uint8Array.from(Array.from({ length: width * 2 }, () => [18, 52, 86, 255]).flat()));
    });
}

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission without replacing the destination on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.pict", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused PICT`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "pict:/out.pict"], fs, cwd: "/", env: {},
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
            if (refusal === "output" && outputBytes > 710) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkPict(await readFuseFile(fs, "/out.pict"));
            expect(outputBytes).toBe((await readFuseFile(fs, "/out.pict")).length);
            expect(checks).toBeGreaterThan(8);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.pict")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.pict"]);
    });
}

it("allows cancellation between buffered PICT pixel chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel PICT encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "pict" }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});

for (const stored of [false, true]) {
    it(`preserves existing output when QuickDraw dimensions cannot represent it, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.pct", original);
        const files = new Map([["/out.pct", original]]);
        const result = await runConvertCli(["-size", "8192x1", "xc:red", "pct:/out.pct"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("PICT dimensions");
        expect(stored ? await readFuseFile(fs, "/out.pct") : files.get("/out.pct")).toEqual(original);
    });
}
