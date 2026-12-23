import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CommandContext } from "safe-bash-contracts/command";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { drainCooperativeSteps, registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import { encodeImageSteps } from "./raw-output.js";

const rgba = Uint8Array.from(Array.from({ length: 16 }, (_, i) => [17 * i, 255 - 13 * i, (29 * i) % 256, [255, 128, 0, 64][i % 4]!]).flat());
const input = Buffer.concat([Buffer.from("P7\nWIDTH 4\nHEIGHT 4\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), rgba]);
// ImageMagick 7.1.2-35 Q16-HDRI recording, independently checked against RG/GB CFA order.
// Native reads these bytes with -size 4x4 -depth 8 (or 16 for repeated sample bytes).
const native8 = Buffer.from("00f222d8cb91b1cb888aaa70637949b3", "hex");

for (const stored of [false, true]) {
    for (const coder of ["BAYER", "BAYERA"]) {
        for (const depth of [8, 16]) {
            it(`writes ${coder} depth ${depth} to the requested path, retained=${stored}`, async () => {
                const fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/in.pam", input);
                const files = new Map<string, Uint8Array>([["/in.pam", input]]);
                const result = await runConvertCli(["/in.pam", "-depth", String(depth), `${coder}:/out.raw`], stored ? { filesystem: fs, cwd: "/" } : files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                const expected = depth === 8 ? native8 : Uint8Array.from([...native8].flatMap(sample => [sample, sample]));
                expect(stored ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(new Uint8Array(expected));
                const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
                expect(paths.sort()).toEqual(["/in.pam", "/out.raw"]);
            });
        }
    }
    for (const limit of [["memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["time", "0"]]) {
        it(`rejects ${limit[0]} exhaustion without output, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.pam", input);
            const files = new Map<string, Uint8Array>([["/in.pam", input]]);
            const result = await runConvertCli(["-limit", ...limit, "/in.pam", "-depth", "8", "BAYER:/out.raw"], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).not.toContain("ENOENT");
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths).toEqual(["/in.pam"]);
        });
    }
    for (const coder of ["RGB", "RGBA"]) {
        it(`preserves ordinary ${coder} output, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/in.pam", input);
            const files = new Map<string, Uint8Array>([["/in.pam", input]]);
            const result = await runConvertCli(["/in.pam", "-depth", "8", `${coder}:/out.raw`], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(stored ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")).toEqual(coder === "RGBA" ? rgba : rgba.filter((_, i) => i % 4 !== 3));
        });
    }
}

it("writes BAYERA through the synchronous SDK", () => {
    const result = runConvertCliSync(["/in.pam", "-depth", "8", "bayera:-"], new Map([["/in.pam", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdoutBytes).toEqual(new Uint8Array(native8));
});

for (const endian of ["MSB", "LSB"]) {
    it(`preserves RGB16 samples and odd row CFA order across chunks, ${endian}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const rgb16 = Buffer.concat([Buffer.from("P6\n4097 2\n65535\n"), Buffer.from(Array.from({ length: 4097 * 2 }, () => [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc]).flat())]);
        await writeFuseFile(fs, "/rgb.ppm", rgb16);
        const args = ["/rgb.ppm", "-depth", "16", "-endian", endian, "-write", "/out.bayera", "null:"];
        const files = new Map<string, Uint8Array>([["/rgb.ppm", rgb16]]);
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(await runConvertCli(args, { filesystem: fs, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
        const expected = Buffer.from(Array.from({ length: 2 }, (_, y) => Array.from({ length: 4097 }, (_, x) => {
            const bytes = y === 0 ? x % 2 === 0 ? [0x12, 0x34] : [0x56, 0x78] : x % 2 === 0 ? [0x56, 0x78] : [0x9a, 0xbc];
            return endian === "MSB" ? bytes : bytes.reverse();
        }).flat()).flat());
        expect(files.get("/out.bayera")).toEqual(new Uint8Array(expected));
        expect(await readFuseFile(fs, "/out.bayera")).toEqual(new Uint8Array(expected));
    });
}

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission and preserves the destination on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.pam", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.raw", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused BAYER`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/in.pam", "-depth", "8", "BAYER:/out.raw"], fs, cwd: "/", env: {},
            signal: controller.signal, stdin: (async function* () {})(),
            stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; },
            checkBudget() {
                if (publishing && ++checks === 2) {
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
            if (refusal === "output") throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            expect(await readFuseFile(fs, "/out.raw")).toEqual(new Uint8Array(native8));
            expect(outputBytes).toBe(16);
            expect(checks).toBeGreaterThanOrEqual(2);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.raw")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pam", "out.raw"]);
    });
}

it("allows cancellation between buffered BAYER chunks", async () => {
    const controller = new AbortController(), reason = new Error("cancel BAYER encoding");
    let checkpoints = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
    const image = { width: 4097, height: 2, data: new Uint8Array(4097 * 2 * 4), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true } as const;
    await expect(drainCooperativeSteps(encodeImageSteps(image, { format: "bayer", netpbmDepth: 8 }), controller.signal)).rejects.toBe(reason);
    expect(checkpoints).toBe(4);
});

it("rejects unsupported BAYER depths before replacing output", async () => {
    const files = new Map<string, Uint8Array>([["/in.pam", input], ["/out.raw", native8]]);
    const result = await runConvertCli(["/in.pam", "-depth", "32", "BAYER:/out.raw"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("BAYER output supports unsigned 8-bit or 16-bit samples");
    expect(files.get("/out.raw")).toBe(native8);
});
