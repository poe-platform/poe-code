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

// AVS: two big-endian 32-bit dimensions, then top-down, unassociated ARGB8.
function checkAvs(bytes: Uint8Array): void {
    expect(bytes.length).toBe(8 + pixels.length);
    const header = new DataView(bytes.buffer, bytes.byteOffset, 8);
    expect(header.getUint32(0)).toBe(17);
    expect(header.getUint32(4)).toBe(11);
    for (let i = 0; i < pixels.length; i += 4) {
        expect([...bytes.subarray(8 + i, 12 + i)]).toEqual([pixels[i + 3], pixels[i], pixels[i + 1], pixels[i + 2]]);
    }
}

for (const stored of [false, true]) {
    for (const target of ["/sample.avs", "avs:/prefavs", "AVS:/prefavs", "avs:-"]) {
        it(`writes AVS via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkAvs(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes AVS with -write and ignores raw depth/endian/interlace, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-depth", "16", "-endian", "LSB", "-interlace", "plane", "-write", "avs:/out", "null:"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkAvs(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
    });
    it(`preserves existing output on pixel-cache refusal, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/chart.png", input);
        await writeFuseFile(fs, "/out.avs", original);
        const files = new Map([["/chart.png", input], ["/out.avs", original]]);
        const result = await runConvertCli(["-limit", "memory", "0", "-limit", "disk", "0", "/chart.png", "avs:/out.avs"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(stored ? await readFuseFile(fs, "/out.avs") : files.get("/out.avs")).toEqual(original);
    });
}

it("writes AVS through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "avs:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkAvs(result.stdoutBytes!);
});

it("streams bounded ARGB chunks and writes opaque alpha for RGB inputs", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "4097x2", "xc:#123456", "avs:-"];
    const buffered = runConvertCliSync(args, new Map());
    const chunks: Uint8Array[] = [];
    const retained = await runConvertCli(args, { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
    expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(chunks.length).toBeGreaterThan(2);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(16384);
    const bytes = Buffer.concat(chunks);
    expect(bytes).toEqual(Buffer.from(buffered.stdoutBytes!));
    expect([...bytes.subarray(0, 8)]).toEqual([0, 0, 16, 1, 0, 0, 0, 2]);
    expect(bytes.subarray(8)).toEqual(Buffer.from(Array.from({ length: 4097 * 2 }, () => [255, 18, 52, 86]).flat()));
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission without replacing the destination on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.avs", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused AVS`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "avs:/out.avs"], fs, cwd: "/", env: {},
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
            if (refusal === "output" && outputBytes > 8) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkAvs(await readFuseFile(fs, "/out.avs"));
            expect(outputBytes).toBe(8 + pixels.length);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.avs")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.avs"]);
    });
}

it("allows cancellation between buffered AVS pixel chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel AVS encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "avs" }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});
