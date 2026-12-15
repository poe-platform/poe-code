import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli } from "./index.js";

function sequence(count: number) {
    return Buffer.from(Array.from({ length: count }, (_, page) => {
        const width = 8 + page % 3, height = 5 + page % 2;
        return `# ImageMagick pixel enumeration: ${width},${height},255,srgb\n` +
            Array.from({ length: width * height }, (_, pixel) => `${pixel % width},${Math.floor(pixel / width)}: (${page % 256},12,34)\n`).join("");
    }).join(""));
}

it.each([10, 100])("enumerates %i TXT frames with one complete source scan", async count => {
    const bytes = sequence(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.txt", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n %m;", "/in.txt"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, page) =>
        `${page} ${8 + page % 3} ${5 + page % 2} ${count} TXT;`).join("") });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(bytes.length + 16384);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) + 8);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
    expect(Buffer.from(await readFuseFile(fs, "/in.txt"))).toEqual(bytes);
});

it("preserves repeated and reversed TXT selectors", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.txt", sequence(4));
    expect(await runIdentifyCli(["-ping", "-format", "%s %w %h %n;", "/in.txt[3,0,2,3]"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stderr: "", stdout: "3 8 6 4;0 8 5 4;2 10 5 4;3 8 6 4;" });
});

it.each(["read", "output"])("releases owned TXT input on %s cancellation", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel TXT");
    onTestFinished(() => fs.destroy());
    const bytes = sequence(20);
    await writeFuseFile(fs, "/in.txt", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const result = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return result;
    });
    await expect(runIdentifyCli(["-ping", "/in.txt"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("scopes TXT metadata to the owned input and verifies its revision", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const count of [2, 3]) {
        await writeFuseFile(fs, "/in.txt", sequence(count));
        expect(await runIdentifyCli(["-ping", "-format", "%n;", "/in.txt"], { filesystem: fs, cwd: "/" }))
            .toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
    }
    let changed = false;
    const release = vi.spyOn(fs, "release");
    await expect(runIdentifyCli(["-ping", "/in.txt"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.txt", sequence(4)); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(release).toHaveBeenCalled();
});

it.each(["# ImageMagick pixel enumeration: 1,1,255,srgb\n", "# ImageMagick pixel enumeration: 1,1,255,srgb\n0,0: (1,2,NaN)\n"])("rejects invalid late TXT records before emitting a selected frame: %j", async tail => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.txt", Buffer.concat([sequence(10), Buffer.from(tail)]));
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", "/in.txt[0]"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("TXT");
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});
