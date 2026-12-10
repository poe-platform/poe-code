import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

const operations = [
    ["-write", "middle.png", "-negate"],
    ["+write", "middle.jpg", "-flip", "-write", "middle.jpg"],
    ["-write", "input", "-gamma", "1.4"],
    ["-write", "palette.png", "-negate", "-remap", "palette.png"],
    ["-write", "middle.png", "-write", "middle.png"],
    ["-write", "null:", "-flip"],
    ["-write", "middle.png", "-remap", "broken"],
    ["-write", "png:-", "-negate"],
    ["-quality", "40", "-write", "palette.jpg", "-remap", "palette.jpg"],
    ["-write", "palette.gif", "-remap", "palette.gif"]
];
async function fixture() {
    return sharp(Uint8Array.from({ length: 1031 * 3 * 4 }, (_, i) => i * 37 % 256), { raw: { width: 1031, height: 3, channels: 4 } }).png().toBuffer();
}
it.each(operations.map(args => ({ args })))("retains intermediate writes $args", async ({ args }) => {
    const bytes = await fixture(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["input", bytes], ["broken", new Uint8Array([1, 2, 3])]]);
    for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file intermediate I/O forbidden"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const argv = ["input", ...args, "out.png"];
    const expected = await runConvertCli(argv, files);
    const actual = await runConvertCli(argv, { filesystem, cwd: "/" });
    expect({ ...actual, stdoutBytes: undefined }).toEqual({ ...expected, stdoutBytes: undefined });
    if (expected.stdoutBytes) expect(decodeImage(actual.stdoutBytes!)).toEqual(decodeImage(expected.stdoutBytes));
    for (const [path, bytes] of files) if (path !== "broken") {
        expect(decodeImage(await readFuseFile(fs, "/" + path))).toEqual(decodeImage(bytes));
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual([...files.keys()].sort());
});
it("defers intermediate publication until later input reads have finished", async () => {
    const bytes = await fixture(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/palette", bytes);
    let paletteRead = false, published = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file intermediate I/O forbidden"); };
        if (key === "lookup") return async (...args: Parameters<typeof target.lookup>) => {
            if (new TextDecoder().decode(args[1]) === "palette") { expect(published).toBe(0); paletteRead = true; }
            return target.lookup(...args);
        };
        if (key === "publish") return async (...args: Parameters<NonNullable<typeof target.publish>>) => {
            expect(paletteRead).toBe(true); published++;
            return target.publish!(...args);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    expect((await runConvertCli(["input", "-write", "middle.png", "-remap", "palette", "out.png"], { filesystem, cwd: "/" })).exitCode).toBe(0);
    expect(published).toBe(2);
});
it("discards pending intermediate snapshots when a later read is cancelled", async () => {
    const bytes = await fixture(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const controller = new AbortController(), reason = new Error("cancel after intermediate encoding");
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/palette", bytes);
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file intermediate I/O forbidden"); };
        if (key === "lookup") return async (...args: Parameters<typeof target.lookup>) => {
            if (new TextDecoder().decode(args[1]) === "palette") { controller.abort(reason); throw reason; }
            return target.lookup(...args);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(runConvertCli(["input", "-write", "middle.png", "-remap", "palette", "out.png"], { filesystem, cwd: "/" }, undefined, controller.signal)).rejects.toBe(reason);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "palette"]);
    expect(await readFuseFile(fs, "/input")).toEqual(bytes);
});
it("keeps stdin distinct from intermediate stdout", async () => {
    const bytes = await fixture(), stdin = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["input", bytes]]);
    await writeFuseFile(fs, "/input", bytes);
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file intermediate I/O forbidden"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const argv = ["input", "-write", "png:-", "-remap", "-", "out.png"];
    const actual = await runConvertCli(argv, { filesystem, cwd: "/" }, stdin), expected = await runConvertCli(argv, files, stdin);
    expect({ ...actual, stdoutBytes: undefined }).toEqual({ ...expected, stdoutBytes: undefined });
    expect(decodeImage(actual.stdoutBytes!)).toEqual(decodeImage(expected.stdoutBytes!));
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
    expect(files.has("-")).toBe(false);
    expect((await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "-")).toBe(false);
});
