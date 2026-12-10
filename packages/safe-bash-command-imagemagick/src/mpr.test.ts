import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

it.each(["mpr:final", "MPR:Final[0]", "null:"])("handles terminal destinations through the public command: %s", async destination => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    let stdout = "", stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(["-size", "1x1", "xc:blue", "-depth", "8", "-write", "saved.ppm", destination]).args,
        cwd: "/", env: {}, fs: filesystem,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toBe("");
    expect(stderr).toBe("");
    expect((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["saved.ppm"]);
    expect([...decodeImage(await readFuseFile(filesystem, "/saved.ppm")).data]).toEqual([0, 0, 255, 255]);
});

for (const mode of ["buffered", "retained", "sync"] as const) {
    it.each(["mpr:final", "MPR:Final[0]", "null:"])(`discards terminal output without losing explicit writes in ${mode}: %s`, async destination => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const run = (args: string[]) => mode === "sync" ? runConvertCliSync(args, files)
            : runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        const names = async () => mode === "retained" ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()];
        expect(await run(["-size", "1x1", "xc:blue", destination])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect(await names()).toEqual([]);
        const keep = new TextEncoder().encode("KEEP");
        if (mode === "retained") await writeFuseFile(filesystem, "/" + destination, keep);
        else files.set(destination, keep);
        expect(await run(["-size", "1x1", "xc:blue", "-depth", "8", "-write", "saved.ppm", destination])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect((await names()).sort()).toEqual([destination, "saved.ppm"].sort());
        const read = (name: string) => mode === "retained" ? readFuseFile(filesystem, "/" + name) : files.get(name)!;
        expect(await read(destination)).toEqual(keep);
        expect([...decodeImage(await read("saved.ppm")).data]).toEqual([0, 0, 255, 255]);
        expect(await run(["saved.ppm", destination])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        expect((await names()).sort()).toEqual([destination, "saved.ppm"].sort());
        expect(await read(destination)).toEqual(keep);
    });

    it.each([["missing.png", "mpr:final"], ["mpr:final"], ["mpr:final", "later.png"], ["xc:blue", "missing.png", "mpr:final"]])(`validates terminal register images in ${mode}: %j`, async (...args) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).not.toBe(0);
        expect(mode === "retained" ? await readFuseDirectory(filesystem, "/") : [...files.keys()]).toEqual([]);
    });

    it(`keeps earlier explicit writes when terminal output fails in ${mode}`, async () => {
        const files = new Map([["broken.bin", new TextEncoder().encode("not an image")]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/broken.bin", files.get("broken.bin")!);
        const args = ["xc:blue", "-depth", "8", "-write", "saved.ppm", "broken.bin", "mpr:final"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).not.toBe(0);
        const output = mode === "retained" ? await readFuseFile(filesystem, "/saved.ppm") : files.get("saved.ppm")!;
        expect([...decodeImage(output).data]).toEqual([0, 0, 255, 255]);
        const names = mode === "retained" ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()];
        expect(names.sort()).toEqual(["broken.bin", "saved.ppm"]);
    });

    it.each([
        { selector: "", colors: ["red", "lime", "blue"] },
        { selector: "[1]", colors: ["lime"] },
        { selector: "[2-0]", colors: ["blue", "lime", "red"] },
        { selector: "[-1]", colors: ["blue"] },
        { selector: "[2,0,2]", colors: ["blue", "red", "blue"] }
    ])(`selects MPR frames in ${mode}: $selector`, async ({ selector, colors }) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["xc:red", "xc:lime", "xc:blue", "-write", "mpr:Seq", "-delete", "0-2", `mpr:Seq${selector}`, "+append", "out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!);
        expect([image.width, image.height]).toEqual([colors.length, 1]);
        const pixels = { red: [255, 0, 0, 255], lime: [0, 255, 0, 255], blue: [0, 0, 255, 255] };
        expect([...image.data]).toEqual(colors.flatMap(color => pixels[color as keyof typeof pixels]));
    });

    it.each([
        { selector: "[1x1+1+0]", pixels: [0, 255, 0, 255] },
        { selector: "[4x1!]", pixels: [255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255] }
    ])(`applies MPR read geometry in ${mode}: $selector`, async ({ selector, pixels }) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["xc:red", "xc:lime", "+append", "-write", "mpr:Saved", "+delete", "-filter", "Point", `mpr:Saved${selector}`, "out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!);
        expect([image.width, image.height]).toEqual([pixels.length / 4, 1]);
        expect([...image.data]).toEqual(pixels);
    });

    it(`crops MPR reads without changing the saved image in ${mode}`, async () => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["xc:red", "xc:lime", "+append", "-write", "mpr:Saved", "+delete", "mpr:Saved[1x1+1+0]", "mpr:Saved", "+append", "out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const image = decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!);
        expect([image.width, image.height]).toEqual([3, 1]);
        expect([...image.data]).toEqual([0, 255, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255]);
    });

    it.each([
        { operations: ["xc:lime", "+append", "-write", "mpr:Saved", "+delete", "mpr:sAvEd"], pixels: [255, 0, 0, 255, 0, 255, 0, 255] },
        { operations: ["-write", "mpr:Saved", "+delete", "xc:blue", "-write", "mpr:SAVED", "+delete", "mpr:Saved"], pixels: [0, 0, 255, 255] },
        { operations: ["(", "+clone", "+write", "MPR:Saved", "+delete", ")", "mpr:sAvEd", "+append"], pixels: [255, 0, 0, 255, 255, 0, 0, 255] },
        { operations: ["-write", "mpr:Saved", "+delete", "xc:blue", "+dither", "-remap", "mpr:sAvEd"], pixels: [255, 0, 0, 255] },
        { operations: ["-write", "mpr:orig", "-negate", "mpr:orig", "+append"], pixels: [0, 255, 255, 255, 255, 0, 0, 255] },
        { operations: ["-write", "mpr:orig", "-negate", "+write", "mpr:orig", "+delete", "mpr:orig"], pixels: [0, 255, 255, 255] },
        { operations: ["(", "+clone", "-write", "mpr:orig", "+delete", ")", "mpr:orig", "+append"], pixels: [255, 0, 0, 255, 255, 0, 0, 255] },
        { operations: ["xc:blue", "-write", "mpr:orig", "-delete", "0-1", "mpr:orig", "+append"], pixels: [255, 0, 0, 255, 0, 0, 255, 255] }
    ])(`keeps registers local and reusable in ${mode}: $operations`, async ({ operations, pixels }) => {
        const files = new Map<string, Uint8Array>(), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const run = (args: string[]) => mode === "sync" ? runConvertCliSync(args, files)
            : runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect((await run(["-size", "1x1", "xc:red", ...operations, "out.png"])).exitCode).toBe(0);
        expect([...decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("out.png")!).data]).toEqual(pixels);
        expect(mode === "retained" ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()]).toEqual(["out.png"]);
        expect((await run(["mpr:orig", "later.png"])).exitCode).toBe(1);
        expect((await run(["-size", "1x1", "xc:blue", "mpr:final"])).exitCode).toBe(0);
        expect(mode === "retained" ? (await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort() : [...files.keys()]).toEqual(["out.png"]);
    });
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each(["-write", "+write"].flatMap(write => ["", "[1]"].flatMap(outputSelector => [
        { write, outputSelector, inputSelector: "", expected: "ff000000ff000000ffffffff" },
        { write, outputSelector, inputSelector: "[0]", expected: "ff0000" }
    ])))(`stores the full MPR sequence under its base name in ${mode}: $write mpr:seq$outputSelector, read $inputSelector`, async ({ write, outputSelector, inputSelector, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out", files.get("out")!);
        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", write, `mpr:seq${outputSelector}`, "-delete", "0-3", `mpr:seq${inputSelector}`, "+append", "-depth", "8", "rgb:out"];
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect("stdout" in result ? result.stdout : stdout).toBe("");
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const bytes = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out") : files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
}
