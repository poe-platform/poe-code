import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const colors = [17, 34, 51, 255, 67, 89, 123, 128, 144, 166, 188, 0, 201, 213, 225, 254];
const input = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// ImageMagick coders/aai.c: little-endian size, BGRA samples, opaque alpha is 254.
function checkAai(bytes: Uint8Array): void {
    expect(bytes.length).toBe(8 + 17 * 11 * 4);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0, true)).toBe(17);
    expect(view.getUint32(4, true)).toBe(11);
    for (let i = 0; i < 17 * 11; i++) {
        const pixel = colors.slice(i % 4 * 4, i % 4 * 4 + 4);
        expect([...bytes.subarray(8 + i * 4, 12 + i * 4)]).toEqual([pixel[2], pixel[1], pixel[0], Math.min(254, pixel[3]!)]);
    }
}

for (const stored of [false, true]) {
    for (const target of ["/sample.aai", "/sample.AAI", "aai:/prefaai", "AAI:/prefaai", "aai:-"]) {
        it(`writes AAI via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkAai(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes AAI via -write, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-write", "aai:/out", "null:"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkAai(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
    });
    it(`keeps the destination on pixel-cache refusal, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/chart.png", input);
        await writeFuseFile(fs, "/out.aai", original);
        const files = new Map([["/chart.png", input], ["/out.aai", original]]);
        const result = await runConvertCli(["-limit", "memory", "0", "-limit", "disk", "0", "/chart.png", "aai:/out.aai"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(stored ? await readFuseFile(fs, "/out.aai") : files.get("/out.aai")).toEqual(original);
    });
}

it("writes AAI through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "aai:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkAai(result.stdoutBytes!);
});

it("streams opaque AAI in bounded chunks across scanlines", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "4097x2", "xc:#123456", "aai:-"];
    const buffered = runConvertCliSync(args, new Map());
    const chunks: Uint8Array[] = [];
    const retained = await runConvertCli(args, { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
    expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(chunks.length).toBeGreaterThan(2);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(16384);
    const bytes = Buffer.concat(chunks);
    expect(bytes).toEqual(Buffer.from(buffered.stdoutBytes!));
    expect(bytes.length).toBe(8 + 4097 * 2 * 4);
    expect([...bytes.subarray(-4)]).toEqual([0x56, 0x34, 0x12, 254]);
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission and preserves existing output on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.aai", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused AAI`);
        let live = 0, reservations = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "aai:/out.aai"], fs, cwd: "/", env: {},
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
                if (++reservations === 5 && refusal === "memory") throw sentinel;
                live += bytes;
                return () => { live -= bytes; };
            } },
        };
        bindFileOutputBudget(context, sink => ({ async write(bytes) {
            outputBytes += bytes.length;
            if (refusal === "output" && outputBytes > 32) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkAai(await readFuseFile(fs, "/out.aai"));
            expect(outputBytes).toBeGreaterThan(17 * 11);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.aai")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.aai"]);
    });
}


for (const stored of [false, true]) {
    it(`writes PPM input as opaque AAI, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const ppm = Uint8Array.from([...new TextEncoder().encode("P6\n2 1\n255\n"), 17, 34, 51, 67, 89, 123]);
        await writeFuseFile(fs, "/in.ppm", ppm);
        const result = await runConvertCli(["/in.ppm", "aai:-"], stored ? { filesystem: fs, cwd: "/" } : new Map([["/in.ppm", ppm]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...result.stdoutBytes!]).toEqual([2, 0, 0, 0, 1, 0, 0, 0, 51, 34, 17, 254, 123, 89, 67, 254]);
    });
    for (const write of [false, true]) {
        it(`adjoins AAI frames with their own dimensions, retained=${stored}, write=${write}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            const files = new Map<string, Uint8Array>();
            const result = await runConvertCli(["-size", "2x1", "xc:red", "-size", "1x2", "xc:blue", ...(write ? ["-write", "aai:/out", "null:"] : ["aai:/out"])], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const bytes = stored ? await readFuseFile(fs, "/out") : files.get("/out")!;
            expect([...bytes]).toEqual([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 255, 254, 0, 0, 255, 254, 1, 0, 0, 0, 2, 0, 0, 0, 255, 0, 0, 254, 255, 0, 0, 254]);
        });
    }
}

for (const stored of [false, true]) {
    it(`keeps AAI byte layout with depth and interlace options, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const result = await runConvertCli(["/chart.png", "-depth", "16", "-endian", "MSB", "-interlace", "plane", "aai:-"], stored ? { filesystem: fs, cwd: "/" } : new Map([["/chart.png", input]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkAai(result.stdoutBytes!);
    });
    it(`writes separate AAI images with +adjoin, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "/chart.png", "+adjoin", "/out.aai"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        for (const path of ["/out-0.aai", "/out-1.aai"]) checkAai(stored ? await readFuseFile(fs, path) : files.get(path)!);
    });
}
