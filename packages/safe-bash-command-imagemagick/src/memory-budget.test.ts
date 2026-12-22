import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMagickCommand, createMontageCommand, createCompositeCommand, createMogrifyCommand, runMagickCli } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAKklEQVR4nGO8LifJgA3o7xPBKs6EVRQPGA4aWNxFlmKV+MgQTR0bhoMGAD9wBHVBsGBTAAAAAElFTkSuQmCC", "base64");
const cases = [
    { command: createMagickCommand(), args: ["in.png", "-resize", "32x24", "-flop", "out.png"], destination: "/out.png" },
    { command: createMagickCommand(), args: ["in.png", "(", "in.png", "-sample", "12x12!", ")", "-morph", "2", "-delete", "0,1,3", "out.png"], destination: "/out.png" },
    { command: createMontageCommand(), args: ["in.png", "in.png", "-tile", "2x1", "-geometry", "+0+0", "out.png"], destination: "/out.png" },
    { command: createCompositeCommand(), args: ["in.png", "in.png", "out.png"], destination: "/out.png" },
    { command: createMogrifyCommand(), args: ["-negate", "in.png"], destination: "/in.png" },
    { command: createMagickCommand(), args: ["in.png", "-sharpen", "1x1", "-depth", "16", "rgba:/out.rgba"], destination: "/out.rgba" },
    { command: createMagickCommand(), args: ["in.png", "-seed", "1", "-sketch", "0x1+30", "-depth", "16", "rgba:/out.rgba"], destination: "/out.rgba" },
    { command: createMagickCommand(), args: ["in.png", "-clahe", "4x4+16+3", "-depth", "16", "rgba:/out.rgba"], destination: "/out.rgba" },
];

async function fixture(args: string[], command: string) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", png);
    await writeFuseFile(fs, "/out.png", new TextEncoder().encode("original"));
    await writeFuseFile(fs, "/out.rgba", new TextEncoder().encode("original"));
    const controller = new AbortController();
    const context: CommandContext = {
        command, args: createCommandArguments(args).args, fs, cwd: "/", env: {},
        signal: controller.signal, stdin: (async function* () {})(),
        stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
    };
    return { fs, controller, context };
}

it.each(cases)("$command.name preserves its destination when working memory is refused", async ({ command, args, destination }) => {
    const { fs, context } = await fixture(args, command.name);
    const original = await readFuseFile(fs, destination);
    const sentinel = new Error("working memory refused");
    const reserve = vi.fn((bytes: number) => { if (bytes > 0) throw sentinel; return () => {}; });
    await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
    expect(reserve).toHaveBeenCalled();
    expect(await readFuseFile(fs, destination)).toEqual(original);
    expect(context.stdout.write).not.toHaveBeenCalled();
});

it.each(cases)("$command.name balances overlapping working memory on success", async ({ command, args, destination }) => {
    const { fs, context } = await fixture(args, command.name);
    const original = await readFuseFile(fs, destination);
    let live = 0, peak = 0, count = 0, active = 0, overlap = 0;
    const reserve = (bytes: number) => {
        expect(bytes).toBeGreaterThan(0);
        live += bytes; count++; active++; peak = Math.max(peak, live); overlap = Math.max(overlap, active);
        let released = false;
        return () => { expect(released).toBe(false); released = true; live -= bytes; active--; };
    };
    expect(await command.execute({ ...context, memoryBudget: { reserve } })).toEqual({ exitCode: 0 });
    expect(count).toBeGreaterThan(0);
    expect(peak).toBeGreaterThan(0);
    expect(overlap).toBeGreaterThan(1);
    expect(live).toBe(0);
    expect(await readFuseFile(fs, destination)).not.toEqual(original);
    const control = await fixture(args, command.name);
    expect(await command.execute(control.context)).toEqual({ exitCode: 0 });
    expect(await readFuseFile(fs, destination)).toEqual(await readFuseFile(control.fs, destination));
});

it.each([2, 5, 10, 20])("releases admitted storage and preserves output on refusal %i", async refusal => {
    const { command, args, destination } = cases[0]!;
    const { fs, context } = await fixture(args, command.name);
    const original = await readFuseFile(fs, destination), sentinel = new Error("late memory refusal");
    let calls = 0, live = 0;
    const reserve = (bytes: number) => {
        if (++calls === refusal) throw sentinel;
        live += bytes;
        return () => { live -= bytes; };
    };
    await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
    expect(calls).toBe(refusal);
    expect(live).toBe(0);
    expect(await readFuseFile(fs, destination)).toEqual(original);
});

it.each(cases)("$command.name releases working storage on cancellation", async ({ command, args, destination }) => {
    const { fs, context, controller } = await fixture(args, command.name);
    const original = await readFuseFile(fs, destination), sentinel = new Error("cancel working memory");
    let calls = 0, live = 0;
    const reserve = (bytes: number) => {
        live += bytes;
        if (++calls === 5) controller.abort(sentinel);
        return () => { live -= bytes; };
    };
    await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
    expect(calls).toBeGreaterThanOrEqual(5);
    expect(live).toBe(0);
    expect(await readFuseFile(fs, destination)).toEqual(original);
});

it.each(cases)("$command.name unwinds refusals during processing and publication", async ({ command, args, destination }) => {
    const baseline = await fixture(args, command.name);
    const sizes: number[] = [];
    await command.execute({ ...baseline.context, memoryBudget: { reserve(bytes) { sizes.push(bytes); return () => {}; } } });
    for (const refusal of new Set([Math.floor(sizes.length / 2), sizes.indexOf(Math.max(...sizes)) + 1, sizes.length])) {
        const { fs, context } = await fixture(args, command.name);
        const original = await readFuseFile(fs, destination), sentinel = new Error("processing memory refused");
        let calls = 0, live = 0;
        const reserve = (bytes: number) => {
            if (++calls === refusal) throw sentinel;
            live += bytes;
            return () => { live -= bytes; };
        };
        await expect(command.execute({ ...context, memoryBudget: { reserve } })).rejects.toBe(sentinel);
        expect(live).toBe(0);
        expect(await readFuseFile(fs, destination)).toEqual(original);
    }
});

it("releases working memory when the output sink fails", async () => {
    const { context } = await fixture(["in.png", "-resize", "32x24", "-flop", "png:-"], "magick");
    const sentinel = new Error("output sink failed");
    let live = 0, peak = 0;
    expect(await createMagickCommand().execute({ ...context,
        stdout: { async write() { throw sentinel; } },
        memoryBudget: { reserve(bytes) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } },
    })).toEqual({ exitCode: 1 });
    expect(peak).toBeGreaterThan(0);
    expect(live).toBe(0);
});


it("admits SDK file conversions and releases their storage", async () => {
    const { fs } = await fixture([], "magick");
    let live = 0, peak = 0;
    const memoryBudget = { reserve(bytes: number) { live += bytes; peak = Math.max(peak, live); return () => { live -= bytes; }; } };
    expect(await runMagickCli(cases[0]!.args, { filesystem: fs, cwd: "/", memoryBudget })).toMatchObject({ exitCode: 0 });
    expect(peak).toBeGreaterThan(0);
    expect(live).toBe(0);
});


it("keeps the local input limit with a shared memory owner", async () => {
    const { fs, context } = await fixture(cases[0]!.args, "magick");
    const original = await readFuseFile(fs, "/out.png");
    let live = 0;
    await expect(createMagickCommand({ limits: { maxInputBytes: png.length - 1 } }).execute({ ...context,
        memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    })).rejects.toThrow("input byte limit");
    expect(live).toBe(0);
    expect(await readFuseFile(fs, "/out.png")).toEqual(original);
});
