import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import { createCompareCommand, createMagickCommand } from "./index.js";

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAKklEQVR4nGO8LifJgA3o7xPBKs6EVRQPGA4aWNxFlmKV+MgQTR0bhoMGAD9wBHVBsGBTAAAAAElFTkSuQmCC", "base64"));
const commands = [
    { command: createCompareCommand(), prefix: [] },
    { command: createMagickCommand(), prefix: ["compare"] },
];

async function fixture(prefix: string[] = [], name = "compare", bytes = png) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/a.png", bytes);
    await writeFuseFile(fs, "/b.png", bytes);
    const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const controller = new AbortController();
    const context: CommandContext = {
        command: name, args: createCommandArguments([...prefix, "-metric", "AE", "/a.png", "/b.png", "null:"]).args,
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
    };
    return { context, controller, opened, async checkFiles() {
        expect(await readFuseFile(fs, "/a.png", { maxBytes: bytes.length })).toEqual(bytes);
        expect(await readFuseFile(fs, "/b.png", { maxBytes: bytes.length })).toEqual(bytes);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a.png", "b.png"]);
        for (const result of opened.mock.results) {
            const entry = await result.value;
            expect(released.mock.calls.filter(call => call[1] === entry.fh)).toHaveLength(1);
        }
    } };
}

it.each(commands)("$command.name propagates memory refusal without a result or file changes", async ({ command, prefix }) => {
    const { context, checkFiles } = await fixture(prefix, command.name);
    const sentinel = new Error("memory refused");
    const reserve = vi.fn((bytes: number) => { expect(bytes).toBeGreaterThan(0); throw sentinel; });
    await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
    expect(reserve).toHaveBeenCalled();
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(context.stderr.write).not.toHaveBeenCalled();
    await checkFiles();
});

it.each(commands)("$command.name accounts overlapping comparison storage and preserves input accounting", async ({ command, prefix }) => {
    const { context, checkFiles } = await fixture(prefix, command.name);
    let live = 0, peak = 0, active = 0, overlap = 0;
    const reserve = (bytes: number) => {
        expect(bytes).toBeGreaterThan(0);
        live += bytes; active++; peak = Math.max(peak, live); overlap = Math.max(overlap, active);
        let released = false;
        return () => { expect(released).toBe(false); released = true; live -= bytes; active--; };
    };
    const check = vi.fn();
    expect(await command.execute({ ...context, memoryBudget: { reserve }, inputBudget: { maxBytes: png.length * 2, check } })).toEqual({ exitCode: 0 });
    expect(peak).toBeGreaterThan(0);
    expect(overlap).toBeGreaterThan(1);
    expect(live).toBe(0);
    expect(context.stderr.write).toHaveBeenCalledWith(new TextEncoder().encode("0 (0)"));
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(check).toHaveBeenLastCalledWith(png.length * 2);
    await checkFiles();
});

it("unwinds reservations and scratch storage on late refusal and cancellation", async () => {
    const command = createCompareCommand(), baseline = await fixture();
    let count = 0;
    await command.execute({ ...baseline.context, memoryBudget: { reserve() { count++; return () => {}; } } });
    expect(count).toBeGreaterThan(2);
    for (const outcome of ["refusal", "cancellation"] as const) {
        for (const stop of new Set([2, Math.ceil(count / 2), count])) {
            const { context, controller, checkFiles } = await fixture();
            const sentinel = new Error(outcome);
            let calls = 0, live = 0;
            const reserve = (bytes: number) => {
                if (++calls === stop) {
                    if (outcome === "refusal") throw sentinel;
                    controller.abort(sentinel);
                }
                live += bytes;
                return () => { live -= bytes; };
            };
            await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
            expect(calls).toBeGreaterThanOrEqual(stop);
            expect(live).toBe(0);
            expect(context.stdout.write).not.toHaveBeenCalled();
            expect(context.stderr.write).not.toHaveBeenCalled();
            await checkFiles();
        }
    }
});

it("preserves input-byte refusal identity and releases working memory", async () => {
    const { context, checkFiles } = await fixture(), sentinel = new Error("input refused");
    let live = 0;
    await expect(createCompareCommand().execute({ ...context,
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
        inputBudget: { maxBytes: png.length - 1, check(bytes) { if (bytes >= png.length) throw sentinel; } },
    })).rejects.toBe(sentinel);
    expect(live).toBe(0);
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(context.stderr.write).not.toHaveBeenCalled();
    await checkFiles();
});

it.each(["success", "refusal", "cancellation"])("retires spilled paired inputs on %s without whole-file reads", async outcome => {
    // Valid PNG with trailing bytes forces nonseekable input beyond its resident page.
    const bytes = new Uint8Array(65536); bytes.set(png);
    const { context, controller, opened, checkFiles } = await fixture([], "compare", bytes);
    vi.spyOn(context.fs, "fileInfo").mockResolvedValue({ seekable: false });
    const reads = vi.spyOn(context.fs, "read"), sentinel = new Error(outcome);
    let live = 0;
    const reserve = (size: number) => {
        if (opened.mock.calls.length > 0) {
            if (outcome === "refusal") throw sentinel;
            if (outcome === "cancellation") controller.abort(sentinel);
        }
        live += size;
        return () => { live -= size; };
    };
    const result = createCompareCommand().execute({ ...context, memoryBudget: { reserve } });
    if (outcome === "success") expect(await result).toEqual({ exitCode: 0 });
    else {
        await expect(result).rejects.toBe(sentinel);
        expect(context.stderr.write).not.toHaveBeenCalled();
    }
    expect(context.stdout.write).not.toHaveBeenCalled();
    expect(live).toBe(0);
    expect(opened).toHaveBeenCalled();
    for (const call of reads.mock.calls) expect(call[3]).toBeLessThanOrEqual(16384);
    await checkFiles();
});
