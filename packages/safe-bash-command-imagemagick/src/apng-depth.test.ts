import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli } from "./index.js";
import { decodeApngSteps } from "./apng-input.js";
import fixture from "./apng-depth-fixture.json" with { type: "json" };

// Four RGBA16 frames, alternating SOURCE/OVER. Samples use the PNG source-over formula.
const input = Buffer.from(fixture.input, "base64");

for (const mode of ["sync", "buffered", "retained"] as const) for (const depth of [8, 16]) {
    it.each(["direct", "coalesce", "write"])(`preserves APNG samples and timing (${mode}, depth=${depth}, %s)`, async variant => {
        const files = new Map<string, Uint8Array>([["/in.png", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const args = ["APNG:/in.png", ...(variant === "coalesce" ? ["-coalesce", "-loop", "3"] : []), "-depth", String(depth),
            ...(variant === "write" ? ["-write", "APNG:/out.png", "null:"] : ["APNG:/out.png"])];
        const result = mode === "sync" ? runConvertCliSync(args, files) : mode === "buffered" ? await runConvertCli(args, files) : await runMagickCli(args, { filesystem: fs, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
        expect(output[24]).toBe(depth);
        const decoder = decodeApngSteps(output);
        let step = decoder.next();
        while (!step.done) step = decoder.next();
        const frames = step.value;
        expect(frames).toHaveLength(4);
        for (const [index, frame] of frames.entries()) {
            expect(frame).toMatchObject({ width: 4, height: 3, delay: [70, 125, 0, 400], loop: variant === "coalesce" ? 3 : 7 });
            expect(Array.from(depth === 16 ? frame.data16! : frame.data)).toEqual(fixture.samples[index]!.map(sample => depth === 16 ? sample : Math.round(sample / 257)));
        }
    });
}

it.each([false, true])("promotes an 8-bit single frame to explicit APNG16 (retained=%s)", async retained => {
    const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const result = await runConvertCli(["-size", "2x1", "xc:red", "-depth", "16", "APNG:/out.png"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect(output[24]).toBe(16);
});

for (const refusal of ["memory", "output", "cancel", "none"] as const) {
    it(`keeps retained APNG output atomic on ${refusal}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const original = new TextEncoder().encode("original");
        await writeFuseFile(fs, "/out.png", original);
        const controller = new AbortController(), sentinel = new Error("APNG budget refused");
        let live = 0, outputBytes = 0, assemblyReserved = false;
        const context: CommandContext = {
            command: "magick", args: ["APNG:/in.png", "-depth", "16", "APNG:/out.png"], fs, cwd: "/", env: {}, signal: controller.signal,
            stdin: (async function* () {})(), stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; }, checkBudget() {},
            memoryBudget: { reserve(bytes) {
                if (bytes === 3 * 4096) {
                    assemblyReserved = true;
                    if (refusal === "memory") throw sentinel;
                }
                live += bytes;
                return () => { live -= bytes; };
            } }
        };
        bindFileOutputBudget(context, sink => ({ async write(bytes) {
            expect(bytes.length).toBeLessThanOrEqual(4096);
            outputBytes += bytes.length;
            if (outputBytes > 100) {
                if (refusal === "output") throw sentinel;
                if (refusal === "cancel") controller.abort(sentinel);
            }
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            expect((await readFuseFile(fs, "/out.png"))[24]).toBe(16);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.png")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(assemblyReserved).toBe(true);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.png", "out.png"]);
    });
}
