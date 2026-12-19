import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255, 0, 0, 0, 255];
const input = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// Independent RGF reader: one-byte dimensions, black=1, LSB-first padded rows.
function checkRgf(bytes: Uint8Array): void {
    expect([...bytes.subarray(0, 2)]).toEqual([17, 11]);
    expect(bytes.length).toBe(2 + 3 * 11);
    for (let y = 0; y < 11; y++) {
        for (let x = 0; x < 17; x++) {
            const black = (bytes[2 + y * 3 + Math.floor(x / 8)]! >> (x % 8)) & 1;
            expect(black).toBe([1, 0, 1, 0, 1][(y * 17 + x) % 5]);
        }
        expect(bytes[2 + y * 3 + 2]! & 254).toBe(0);
    }
}

for (const stored of [false, true]) {
    for (const target of ["/sample.rgf", "rgf:/prefrgf", "RGF:/prefrgf", "rgf:-"]) {
        it(`writes RGF via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkRgf(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes RGF with -write without altering subsequent output, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-write", "rgf:/out", "rgba:-"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkRgf(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
        expect(result.stdoutBytes).toEqual(Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!));
    });
    for (const size of ["256x1", "1x256"]) {
        it(`rejects ${size} without replacing the destination, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("KEEP");
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/out.rgf", original);
            const files = new Map([["/out.rgf", original]]);
            const result = await runConvertCli(["-size", size, "xc:black", "rgf:/out.rgf"], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("255");
            expect(stored ? await readFuseFile(fs, "/out.rgf") : files.get("/out.rgf")).toEqual(original);
        });
    }
    it(`supports byte dimension boundaries and padded rows, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [width, height] of [[1, 1], [8, 1], [255, 255]] as const) {
            const result = await runConvertCli(["-size", `${width}x${height}`, "xc:black", "rgf:-"], stored ? { filesystem: fs, cwd: "/" } : new Map());
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const row = new Uint8Array(Math.ceil(width / 8)).fill(255);
            row[row.length - 1] = 2 ** (width % 8 || 8) - 1;
            expect(result.stdoutBytes!.subarray(0, 2)).toEqual(Uint8Array.of(width, height));
            expect(result.stdoutBytes!.length).toBe(2 + row.length * height);
            for (let y = 0; y < height; y++) expect(result.stdoutBytes!.subarray(2 + y * row.length, 2 + (y + 1) * row.length)).toEqual(row);
        }
    });
}

it("writes RGF through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "rgf:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkRgf(result.stdoutBytes!);
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission and preserves existing output on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("KEEP");
        await writeFuseFile(fs, "/out.rgf", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused RGF`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "rgf:/out.rgf"], fs, cwd: "/", env: {},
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
            if (refusal === "output" && outputBytes > 2) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkRgf(await readFuseFile(fs, "/out.rgf"));
            expect(outputBytes).toBe(35);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.rgf")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.rgf"]);
    });
}
