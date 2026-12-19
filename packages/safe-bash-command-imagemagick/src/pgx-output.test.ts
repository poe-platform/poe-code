import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// Colored and transparent pixels make accidental RGB/alpha export observable.
const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255, 0, 0, 0, 255];
const input = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// Independent PGX parser: unsigned, byte-aligned samples, no scanline padding.
function checkPgx(bytes: Uint8Array, depth = 8, endian = "ML"): void {
    const end = bytes.indexOf(10);
    expect(new TextDecoder().decode(bytes.subarray(0, end))).toBe(`PG ${endian} + ${depth} 17 11`);
    expect(bytes.length).toBe(end + 1 + 17 * 11 * depth / 8);
    const view = new DataView(bytes.buffer, bytes.byteOffset + end + 1, bytes.length - end - 1);
    const maximum = 2 ** depth - 1;
    for (let i = 0; i < 17 * 11; i++) {
        const sample = depth === 8 ? view.getUint8(i) : depth === 16 ? view.getUint16(i * 2, endian === "LM") : view.getUint32(i * 4, endian === "LM");
        expect(sample).toBe(Math.round([0.212656, 0.715158, 0.072186, 1, 0][i % 5]! * maximum));
    }
}

for (const stored of [false, true]) {
    for (const target of ["/sample.pgx", "pgx:/prefpgx", "PGX:/prefpgx", "pgx:-"]) {
        it(`writes PGX via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkPgx(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes 16-bit PGX with explicit little endian using -write, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-depth", "16", "-endian", "LSB", "-write", "pgx:/out", "null:"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkPgx(stored ? await readFuseFile(fs, "/out") : files.get("/out")!, 16, "LM");
    });
}

it("writes PGX through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "-depth", "16", "pgx:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkPgx(result.stdoutBytes!, 16);
});

for (const stored of [false, true]) {
    it(`retains fractional grayscale precision, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const result = await runConvertCli(["-size", "3x1", "xc:gray(50%)", "-evaluate", "add", "0.1%", "-depth", "16", "pgx:-"], stored ? { filesystem: fs, cwd: "/" } : new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(result.stdoutBytes!);
        expect(bytes.subarray(0, bytes.indexOf(10)).toString()).toBe("PG ML + 16 3 1");
        expect(bytes.subarray(bytes.indexOf(10) + 1).toString("hex")).toBe("804180418041");
    });
}

it("streams PGX across rows and bounded pixel chunks", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", "4097x2", "xc:#123456", "-depth", "16", "pgx:-"];
    const buffered = runConvertCliSync(args, new Map());
    const chunks: Uint8Array[] = [];
    const retained = await runConvertCli(args, { filesystem: fs, cwd: "/", stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
    expect(retained).toMatchObject({ exitCode: 0, stderr: "" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(chunks.length).toBeGreaterThan(2);
    expect(Math.max(...chunks.map(chunk => chunk.length))).toBeLessThanOrEqual(16384);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered.stdoutBytes!));
    expect(Buffer.concat(chunks).length).toBe(Buffer.byteLength("PG ML + 16 4097 2\n") + 4097 * 2 * 2);
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission and preserves existing output on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.pgx", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused PGX`);
        let live = 0, reservations = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "pgx:/out.pgx"], fs, cwd: "/", env: {},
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
            checkPgx(await readFuseFile(fs, "/out.pgx"));
            expect(outputBytes).toBeGreaterThan(17 * 11);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.pgx")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.pgx"]);
    });
}

for (const stored of [false, true]) {
    it(`writes unsigned 32-bit PGX samples, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const pixels = Uint8Array.from([...new TextEncoder().encode("P5\n3 1\n65535\n"), 0x12, 0x34, 0x43, 0x21, 0xff, 0xff]);
        await writeFuseFile(fs, "/in.pgm", pixels);
        const result = await runConvertCli(["/in.pgm", "-depth", "32", "pgx:-"], stored ? { filesystem: fs, cwd: "/" } : new Map([["/in.pgm", pixels]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = Buffer.from(result.stdoutBytes!);
        expect(bytes.subarray(0, bytes.indexOf(10)).toString()).toBe("PG ML + 32 3 1");
        expect(bytes.subarray(bytes.indexOf(10) + 1).toString("hex")).toBe("1234123443214321ffffffff");
    });
    it(`keeps the destination on pixel-cache refusal, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/chart.png", input);
        await writeFuseFile(fs, "/out.pgx", original);
        const files = new Map([["/chart.png", input], ["/out.pgx", original]]);
        const result = await runConvertCli(["-limit", "memory", "0", "-limit", "disk", "0", "/chart.png", "pgx:/out.pgx"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(1);
        expect(stored ? await readFuseFile(fs, "/out.pgx") : files.get("/out.pgx")).toEqual(original);
    });
}
