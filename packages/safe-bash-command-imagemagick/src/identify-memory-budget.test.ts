import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import { createIdentifyCommand, createMagickCommand } from "./index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAACjElEQVR4nAXBAwAYRBQA0H93/+7j7t/PxrJte7Vst2zbLa+tWloYsm3Xsm3btvkeAECAaSMsnWALhMMyjClwF8EbDL8LTKqwcIUNGuxncEaHmxxeAAjfh+AxzJ3CGhh2y+HEEq6i8ASHzyWQhplrWKmF7Swc08NFHh4AiO+H+F+M06S4FMbNczy0xNEU7+T4usTfNE5S40Itrm9x3x5P93gjQHo+pO9i6inNhWn1nHYtaTilKzk9LukzTaWmmVpa0dK2PR3t6UIAvD/gexH/TTg14pIZNyt4COEoxjsEX1P8teLEDRc0XK/jPo6nAeQbQn4u5m9TNsxz5rxaybtQHsb5CsmPaf605tzyjJZX6Hkbz0cBlAtCuS+Wd1P5B8tUuSxRyqZUDuZyjpTbtbxayy+tTGRlgV7W9bI3AJ0a6PpIzyb6BqllmqPQqkQ7M50gdLnSo5U+aYRGM3Ra3mlrAD4y8PmRxyV+B/nvzFMWXpx4E+aDhM9Wvq3yK41/Np6w8/zO6wDIXkFOiXJdkmdQvs5Si8xOMohlJ5GhKpdVeaTJxyapy/QuywHoVkGHRD0v6b2ob2f9q+gUpIuxbix6oOpZVW9t+rLpT10ncJ0PoK4d6p6xjkj1WqxP5/pVqUp1Nq6rSN1R6/G1Xtrqw1Y/6jV6nQ6gLRvalrEdkdq52O7J7a3S/qQ2ObdFpW2k7YDazmztFmsv9fajt/EBbN5ga0XbI9nJaNdke6rYl2TCNqvYymo7VDuu2SVmD3X70C0A9AGhLxP74NQPxz4297tLf5P6H9wnk76I9g1r37/1kdZv7v1F7z8A+HjB54m+ZvLd0U/KfnXxJ8m/YGfxWdQHVt+++bHmF3d/0P2D/wH4PI6B7iplYQAAAABJRU5ErkJggg==", "base64");

async function fixture(magick = false) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/a.png", png);
    await writeFuseFile(fs, "/b.png", png);
    const controller = new AbortController();
    let stdout = "";
    const context: CommandContext = {
        command: magick ? "magick" : "identify",
        args: createCommandArguments([...(magick ? ["identify"] : []), "-format", "%k", "/a.png"]).args,
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { write: vi.fn(async bytes => { stdout += new TextDecoder().decode(bytes); }) },
        stderr: { write: vi.fn(async () => {}) },
    };
    return { fs, controller, context, output: () => stdout, command: magick ? createMagickCommand() : createIdentifyCommand() };
}

async function unchanged(fs: ReturnType<typeof createMemoryFuseFileSystem>) {
    expect(await readFuseFile(fs, "/a.png")).toEqual(new Uint8Array(png));
    expect(await readFuseFile(fs, "/b.png")).toEqual(new Uint8Array(png));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a.png", "b.png"]);
}

it.each([false, true])("identify admits overlapping working memory and releases it (magick=%s)", async magick => {
    const { fs, context, command, output } = await fixture(magick);
    let live = 0, peak = 0, active = 0, overlap = 0;
    expect(await command.execute({ ...context, memoryBudget: { reserve(bytes) {
        expect(bytes).toBeGreaterThan(0);
        live += bytes; active++; peak = Math.max(peak, live); overlap = Math.max(overlap, active);
        let released = false;
        return () => { expect(released).toBe(false); released = true; live -= bytes; active--; };
    } } })).toEqual({ exitCode: 0 });
    expect(output()).toBe("256");
    expect(peak).toBeGreaterThan(0);
    expect(overlap).toBeGreaterThan(1);
    expect(live).toBe(0);
    expect(context.stderr.write).not.toHaveBeenCalled();
    await unchanged(fs);
});

it.each([false, true])("identify preserves owner refusal and unwinds early and late admissions (magick=%s)", async magick => {
    const baseline = await fixture(magick);
    let admissions = 0;
    await baseline.command.execute({ ...baseline.context, memoryBudget: { reserve() { admissions++; return () => {}; } } });
    expect(admissions).toBeGreaterThan(0);
    for (const refusal of new Set([1, 2, Math.ceil(admissions / 2), admissions])) {
        const { fs, context, command, output } = await fixture(magick);
        const sentinel = new Error("identify memory refused");
        let calls = 0, live = 0;
        await expect(command.execute({ ...context, memoryBudget: { reserve(bytes) {
            if (++calls === refusal) throw sentinel;
            live += bytes;
            return () => { live -= bytes; };
        } } })).rejects.toBe(sentinel);
        expect(calls).toBe(refusal);
        expect(live).toBe(0);
        expect(output()).toBe("");
        expect(context.stderr.write).not.toHaveBeenCalled();
        await unchanged(fs);
    }
});

it("identify releases live memory on cancellation", async () => {
    const { fs, context, command, controller, output } = await fixture();
    const sentinel = new Error("identify cancelled");
    let live = 0, calls = 0;
    await expect(command.execute({ ...context, memoryBudget: { reserve(bytes) {
        live += bytes;
        if (++calls === 3) controller.abort(sentinel);
        return () => { live -= bytes; };
    } } })).rejects.toBe(sentinel);
    expect(live).toBe(0);
    expect(output()).toBe("");
    await unchanged(fs);
});

it("identify preserves input-byte refusal before output", async () => {
    const { fs, context, command, output } = await fixture();
    const sentinel = new Error("input refused");
    let live = 0;
    const check = vi.fn((bytes: number) => { if (bytes > png.length - 1) throw sentinel; });
    await expect(command.execute({ ...context, inputBudget: { maxBytes: png.length - 1, check }, memoryBudget: { reserve(bytes) {
        live += bytes; return () => { live -= bytes; };
    } } })).rejects.toBe(sentinel);
    expect(check).toHaveBeenCalledWith(png.length);
    expect(live).toBe(0);
    expect(output()).toBe("");
    await unchanged(fs);
});
