import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createMontageCommand, createMagickCommand, runMontageCli, runMagickCli } from "./index.js";

for (const entry of ["sdk", "magick-sdk", "command", "magick-command"] as const)
// Compare both renderers across the full layout matrix once. The wrappers share
// runMontageCli; a small multi-page layout checks their argument and file routing.
for (const settings of entry === "sdk"
    ? [[], ["-tile", "2x1"], ["-geometry", "7x9+1+3", "-gravity", "southeast"], ["-border", "2", "-bordercolor", "#13579b81", "-background", "#2468ac71"], ["-geometry", "13x11+0+0", "-border", "1", "-background", "none"]]
    : [["-geometry", "7x9+1+3", "-tile", "2x1", "-gravity", "southeast", "-border", "1", "-background", "none"]])
it(`retains montage via ${entry} ${settings.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    for (const [name, width, height] of [["a", 19, 23], ["b", 11, 13], ["c", 17, 7]] as const) {
        const bytes = await sharp(Uint8Array.from({ length: width * height * 4 }, (_, i) => i * 37 % 256), { raw: { width, height, channels: 4 } }).png().toBuffer();
        files.set(name, bytes); await writeFuseFile(fs, "/" + name, bytes);
    }
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file montage I/O forbidden"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const args = [...settings, "a", "b", "c", "out.png"], expected = await runMontageCli(args, files);
    expect(expected.exitCode).toBe(0);
    if (entry === "sdk" || entry === "magick-sdk") {
        const runner = entry === "sdk" ? runMontageCli : runMagickCli;
        expect(await runner(entry === "sdk" ? args : ["montage", ...args], { filesystem, cwd: "/" })).toEqual(expected);
    } else {
        const command = entry === "command" ? createMontageCommand() : createMagickCommand(), arguments_ = createCommandArguments(entry === "command" ? args : ["montage", ...args]);
        const sink = { async write() {} };
        expect(await command.execute({ command: command.name, args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs: filesystem, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: sink, stderr: sink } as CommandContext)).toEqual({ exitCode: 0 });
    }
    const outputs = settings.includes("-tile") ? ["out-0.png", "out-1.png"] : ["out.png"];
    for (const output of outputs) expect(decodeImage(await readFuseFile(fs, "/" + output))).toEqual(decodeImage(files.get(output)!));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["a", "b", "c", ...outputs]);
});

it.each(["magick-sdk", "command", "magick-command"] as const)("preserves montage errors through %s", async entry => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = Uint8Array.of(5, 6, 7);
    await writeFuseFile(fs, "/out.png", original);
    const args = ["missing", "out.png"], expected = await runMontageCli(args, new Map());
    expect(expected.exitCode).toBe(1);
    if (entry === "magick-sdk") {
        expect(await runMagickCli(["montage", ...args], { filesystem: fs, cwd: "/" })).toEqual(expected);
    } else {
        const command = entry === "command" ? createMontageCommand() : createMagickCommand();
        const arguments_ = createCommandArguments(entry === "command" ? args : ["montage", ...args]);
        let stderr = "";
        expect(await command.execute({ command: command.name, args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() { throw new Error("unexpected stdout"); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } } as CommandContext)).toEqual({ exitCode: 1 });
        expect(stderr).toBe(expected.stderr);
    }
    expect(await readFuseFile(fs, "/out.png")).toEqual(original);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["out.png"]);
});

it.each([[], ["-geometry", "11x7+0+0"], ["-tile", "2x1", "-border", "2"]].map(settings => [settings]))("preserves animated input selections and generated operands: %j", async settings => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp(Uint8Array.from({ length: 9 * 10 * 4 }, (_, i) => i % 4 === 3 ? 255 : i * 59 % 256), { raw: { width: 9, height: 10, channels: 4 } }).gif({ pageHeight: 5 }).toBuffer();
    await writeFuseFile(fs, "/input.gif", bytes);
    const files = new Map([["input.gif", bytes]]), args = [...settings, "input.gif[1,0]", "xc:red", "out.png"];
    expect(await runMontageCli(args, { filesystem: fs, cwd: "/" })).toEqual(await runMontageCli(args, files));
    const outputs = settings.includes("-tile") ? ["out-0.png", "out-1.png"] : ["out.png"];
    for (const output of outputs) expect(decodeImage(await readFuseFile(fs, "/" + output))).toEqual(decodeImage(files.get(output)!));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.gif", ...outputs]);
});

it("evicts layout and frame metadata while preserving every tile", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>(), args: string[] = ["-geometry", "2x3+0+0", "-tile", "13x"];
    for (let i = 0; i < 141; i++) {
        const name = "tile" + i, bytes = await sharp({ create: { width: 2, height: 3, channels: 3, background: { r: i, g: 255 - i, b: i * 3 % 256 } } }).png().toBuffer();
        files.set(name, bytes); await writeFuseFile(fs, "/" + name, bytes); args.push(name);
    }
    args.push("out.png");
    expect(await runMontageCli(args, { filesystem: fs, cwd: "/" })).toEqual(await runMontageCli(args, files));
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
    expect((await readFuseDirectory(fs, "/")).length).toBe(142);
});

it.each([[], ["missing", "out.png"], ["corrupt", "out.png"], ["-geometry", "5x5", "corrupt", "out.png"]].map(args => [args]))("preserves montage diagnostics and cleanup: %j", async args => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = Uint8Array.of(1, 2, 3), files = new Map([["corrupt", bytes]]);
    await writeFuseFile(fs, "/corrupt", bytes);
    expect(await runMontageCli(args, { filesystem: fs, cwd: "/" })).toEqual(await runMontageCli(args, files));
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["corrupt"]);
});

it("retains the original input after its path is replaced during layout", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const original = await sharp({ create: { width: 7, height: 9, channels: 3, background: "red" } }).png().toBuffer(), replacement = await sharp({ create: { width: 13, height: 11, channels: 3, background: "blue" } }).png().toBuffer();
    await writeFuseFile(fs, "/input", original);
    let reads = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "open") return async (...args: Parameters<typeof target.open>) => { reads++; return target.open(...args); };
        if (key === "release") return async (...args: Parameters<typeof target.release>) => { await target.release(...args); await writeFuseFile(fs, "/input", replacement); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    const files = new Map([["input", original]]), args = ["input", "out.png"];
    expect(await runMontageCli(args, { filesystem, cwd: "/" })).toEqual(await runMontageCli(args, files));
    expect(reads).toBe(1);
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
});

it("awaits owned stdout chunks and retires all backing after cancellation", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp({ create: { width: 131, height: 137, channels: 3, background: "red" } }).bmp().toBuffer();
    await writeFuseFile(fs, "/input", bytes);
    const controller = new AbortController(), failure = new Error("stop montage stdout");
    let writes = 0, writing = false;
    await expect(runMontageCli(["input", "input", "bmp:-"], { filesystem: fs, cwd: "/", stdout: { async write(chunk) {
        expect(writing).toBe(false); writing = true;
        const snapshot = new Uint8Array(chunk); await Promise.resolve(); expect(chunk).toEqual(snapshot);
        writing = false; if (++writes === 3) controller.abort(failure);
    } } }, undefined, controller.signal)).rejects.toBe(failure);
    expect(writes).toBe(3);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});

it("enforces cumulative input admission before publishing a montage", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp({ create: { width: 7, height: 9, channels: 3, background: "red" } }).png().toBuffer(), old = Uint8Array.of(5, 6, 7), failure = new Error("montage input limit");
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/out.png", old);
    await expect(runMontageCli(["input", "input", "out.png"], { filesystem: fs, cwd: "/", inputBudget: { check(total) { if (total > bytes.length) throw failure; } } })).rejects.toBe(failure);
    expect(await readFuseFile(fs, "/out.png")).toEqual(old);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "out.png"]);
});

it("preserves the output when cancellation interrupts source snapshotting", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp({ create: { width: 101, height: 103, channels: 3, background: "red" } }).bmp().toBuffer(), old = Uint8Array.of(5, 6, 7), failure = new Error("cancel montage read"), controller = new AbortController();
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/out.png", old);
    let closed = 0;
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "read") return async (...args: Parameters<typeof target.read>) => { const chunk = await target.read(...args); controller.abort(failure); return chunk; };
        if (key === "release") return async (...args: Parameters<typeof target.release>) => { closed++; await target.release(...args); };
        const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(runMontageCli(["input", "out.png"], { filesystem, cwd: "/" }, undefined, controller.signal)).rejects.toBe(failure);
    expect(closed).toBe(1); expect(await readFuseFile(fs, "/out.png")).toEqual(old);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input", "out.png"]);
});

it("preserves wide PNG tile alpha rounding across bounded spans", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const bytes = await sharp(Uint8Array.from({ length: 12001 * 3 * 4 }, (_, index) => index * 73 % 256), { raw: { width: 12001, height: 3, channels: 4 } }).png().toBuffer();
    await writeFuseFile(fs, "/input", bytes);
    const files = new Map([["input", bytes]]), args = ["-geometry", "+4+3", "-background", "#98765473", "-border", "1", "-bordercolor", "#12345689", "input", "out.png"];
    expect(await runMontageCli(args, { filesystem: fs, cwd: "/" })).toEqual(await runMontageCli(args, files));
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
});
