import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 coders/vicar.c: BYTE, one top-down grayscale plane,
// starting immediately after the fixed 4096-byte label (no row padding).
function checkVicar(bytes: Uint8Array, width: number, height: number, samples: number[]) {
    const header = new TextDecoder().decode(bytes.subarray(0, 4096));
    const fields = Object.fromEntries(header.replaceAll("\0", " ").trim().split(" ").filter(Boolean).map(field => field.split("=")));
    expect(fields).toMatchObject({ LBLSIZE: "4096", FORMAT: "'BYTE'", TYPE: "'IMAGE'", DIM: "2", EOL: "0", RECSIZE: String(width), ORG: "'BSQ'", NL: String(height), NS: String(width), NB: "1", NBB: "0", NLB: "0" });
    expect(bytes).toHaveLength(4096 + width * height);
    expect([...bytes.subarray(4096)]).toEqual(samples);
}

for (const mode of ["sync", "buffered", "retained"] as const) {
    for (const target of ["sample.vicar", "vicar:prefvicar", "VICAR:prefvicar", "VICAR:-"]) for (const write of [false, true]) {
        it(`writes VICAR ${mode} ${target} write=${write}`, async () => {
            const width = 17, height = 11;
            // Primary colors, gray, white, black; varying alpha must not affect luma.
            const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [128, 128, 128], [255, 255, 255], [0, 0, 0]];
            const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? i % 256 : colors[Math.floor(i / 4) % colors.length]![i % 4]!);
            const input = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
            const files = new Map([["chart.png", input]]), fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const args = ["chart.png", "-depth", "16", ...(write ? ["-write", target, "null:"] : [target])];
            const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.slice(target.indexOf(":") + 1);
            const bytes = path === "-" ? result.stdoutBytes! : mode === "retained" ? await readFuseFile(fs, "/" + path) : files.get(path)!;
            checkVicar(bytes, width, height, Array.from({ length: width * height }, (_, i) => [54, 182, 18, 128, 255, 0][i % 6]!));
            const names = mode === "retained" ? (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(names.sort()).toEqual(["chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
}

it.each([false, true])("keeps row order across encoding chunks (retained=%s)", async retained => {
    const width = 4101, height = 2, files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["-size", `${width}x${height}`, "xc:red", "vicar:-"];
    const result = await runConvertCli(args, retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkVicar(result.stdoutBytes!, width, height, Array(width * height).fill(54));
});

it.each([false, true])("splits VICAR frames (retained=%s)", async retained => {
    const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const result = await runConvertCli(["xc:red", "xc:blue", "out.vicar"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [index, sample] of [54, 18].entries()) {
        checkVicar(retained ? await readFuseFile(fs, `/out-${index}.vicar`) : files.get(`out-${index}.vicar`)!, 1, 1, [sample]);
    }
});

it.each(["success", "cpu", "memory", "output", "cancel"] as const)("preserves admission and atomic publication: %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = Uint8Array.of(1, 2, 3), reason = new Error(`${mode} refused`), controller = new AbortController();
    await writeFuseFile(fs, "/out.vicar", original);
    let live = 0, allocations = 0, checks = 0, outputBytes = 0, stderr = "";
    const context: CommandContext = {
        command: "magick", args: ["-size", "4101x2", "xc:red", "vicar:out.vicar"], fs, cwd: "/", env: {},
        signal: controller.signal, stdin: (async function* () {})(), registerCleanup() {},
        stdout: { async write() { throw new Error("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; if (mode === "cpu" && outputBytes > 0) throw reason; },
        memoryBudget: { reserve(bytes) {
            allocations++;
            if (mode === "memory" && allocations === 5) throw reason;
            live += bytes;
            return () => { live -= bytes; };
        } }
    };
    bindFileOutputBudget(context, sink => ({ async write(chunk) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
        if (mode === "output" && outputBytes + chunk.length > 4096) throw reason;
        outputBytes += chunk.length;
        await sink.write(chunk);
        if (mode === "cancel") controller.abort(reason);
    } }));
    const run = createMagickCommand().execute(context);
    if (mode === "cpu" || mode === "memory" || mode === "cancel") await expect(run).rejects.toBe(reason);
    else expect(await run).toEqual({ exitCode: mode === "output" ? 1 : 0 });
    expect(live).toBe(0);
    expect(allocations).toBeGreaterThan(0);
    expect(checks).toBeGreaterThan(0);
    expect(stderr).toBe(mode === "output" ? "magick: output refused\n" : "");
    const bytes = await readFuseFile(fs, "/out.vicar");
    if (mode === "success") {
        checkVicar(bytes, 4101, 2, Array(8202).fill(54));
        expect(outputBytes).toBe(bytes.length);
    } else expect(bytes).toEqual(original);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out.vicar"]);
});
