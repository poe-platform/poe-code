import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { encodeImageSteps } from "./raw-output.js";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const rgb = Uint8Array.from(Array.from({ length: 16 }, (_, i) => [17 * i, 255 - 13 * i, (29 * i) % 256]).flat());
const input = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 4\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), rgb]);

function checkSf3(bytes: Uint8Array, depth: number): void {
    expect(bytes.length).toBe(30 + 48 * depth / 8);
    expect([...bytes.subarray(0, 11)]).toEqual([129, 83, 70, 51, 0, 224, 208, 13, 10, 10, 3]);
    const header = new DataView(bytes.buffer, bytes.byteOffset, 30);
    expect(header.getUint32(11, true)).toBe(crc32(bytes.subarray(16)));
    expect(header.getUint8(15)).toBe(0);
    expect(header.getUint32(16, true)).toBe(4);
    expect(header.getUint32(20, true)).toBe(4);
    expect(header.getUint32(24, true)).toBe(1);
    expect([...bytes.subarray(28, 30)]).toEqual([3, depth === 8 ? 0x11 : 0x12]);
    expect([...bytes.subarray(30)]).toEqual(depth === 8 ? [...rgb] : [...rgb].flatMap(value => [value, value]));
}

for (const retained of [false, true]) {
    for (const depth of [8, 16]) for (const target of ["SF3:/out.raw", "sf3:-", "/out.sf3"]) {
        it(`writes RGB${depth} SF3 to ${target}, retained=${retained}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.png", input);
            const files = new Map([["/in.png", input as Uint8Array]]);
            const result = await runConvertCli(["/in.png", "-depth", String(depth), target], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkSf3(path === "-" ? result.stdoutBytes! : retained ? await readFuseFile(fs, path) : files.get(path)!, depth);
            const paths = retained ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/in.png", ...(path === "-" ? [] : [path])].sort());
        });
    }

    it(`writes SF3 via -write, retained=${retained}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const files = new Map([["/in.png", input as Uint8Array]]);
        const result = await runConvertCli(["/in.png", "-depth", "16", "-write", "SF3:/out", "null:"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkSf3(retained ? await readFuseFile(fs, "/out") : files.get("/out")!, 16);
    });

    for (const limits of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
        it(`refuses ${limits.join(" ")} without output, retained=${retained}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.png", input);
            const files = new Map([["/in.png", input as Uint8Array]]);
            const result = await runConvertCli([...limits, "/in.png", "-depth", "8", "SF3:/out"], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toMatch(/(?:resource|time|cache).*limit|exhausted/i);
            const paths = retained ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths).toEqual(["/in.png"]);
        });
    }
}

it("writes SF3 through the synchronous SDK", () => {
    const result = runConvertCliSync(["/in.png", "-depth", "8", "SF3:-"], new Map([["/in.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkSf3(result.stdoutBytes!, 8);
});

it("streams bounded RGB16 chunks with a checksum covering the complete image", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "4097x2", "xc:#123456", "-depth", "16", "SF3:-"];
    const buffered = runConvertCliSync(args, new Map());
    const chunks: Uint8Array[] = [];
    const retained = await runConvertCli(args, { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
    expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(chunks.length).toBeGreaterThan(2);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(16384);
    const bytes = Buffer.concat(chunks);
    expect(bytes).toEqual(Buffer.from(buffered.stdoutBytes!));
    expect(bytes.readUInt32LE(11)).toBe(crc32(bytes.subarray(16)));
    expect(bytes.subarray(30)).toEqual(Buffer.from(Array.from({ length: 4097 * 2 }, () => [18, 18, 52, 52, 86, 86]).flat()));
});

for (const retained of [false, true]) {
    it(`preserves non-repeated 16-bit RGB samples, retained=${retained}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const pam = Buffer.concat([Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 65535\nTUPLTYPE RGB\nENDHDR\n"), Buffer.from([0, 1, 18, 52, 254, 220, 171, 205, 128, 1, 255, 255])]);
        await writeFuseFile(fs, "/in.pam", pam);
        const result = await runConvertCli(["/in.pam", "-depth", "16", "SF3:-"], retained ? { filesystem: fs, cwd: "/" } : new Map([["/in.pam", pam]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect([...result.stdoutBytes!.subarray(30)]).toEqual([1, 0, 52, 18, 220, 254, 205, 171, 1, 128, 255, 255]);
    });

    it(`rejects unsupported depth and alpha without replacing existing output, retained=${retained}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        const files = new Map([["/in.png", input as Uint8Array], ["/out.sf3", original]]);
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        for (const args of [["-depth", "32"], ["-alpha", "on"]]) {
            const result = await runConvertCli(["/in.png", ...args, "SF3:/out.sf3"], retained ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("SF3 output supports");
            expect(retained ? await readFuseFile(fs, "/out.sf3") : files.get("/out.sf3")).toEqual(original);
        }
    });
}

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission without replacing the destination on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.sf3", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused SF3`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/in.png", "sf3:/out.sf3"], fs, cwd: "/", env: {},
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
            if (refusal === "output" && outputBytes > 30) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkSf3(await readFuseFile(fs, "/out.sf3"), 8);
            expect(outputBytes).toBe(30 + rgb.length);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.sf3")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.png", "out.sf3"]);
    });
}

it("allows cancellation between buffered SF3 pixel chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel SF3 encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "sf3" }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});
