import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createConvertCommand, createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const input = new TextEncoder().encode(`P3\n6 4\n255\n${Array.from({ length: 24 }, (_, i) => i === 8 ? "255 0 0" : i === 15 ? "0 0 255" : "255 255 255").join("\n")}\n`);
const cases = [
    { options: ["-resize", "50%"], size: [3, 2] },
    { options: ["-rotate", "90"], size: [4, 6] },
    { options: ["-flip"], size: [6, 4] },
    { options: ["-strip", "-quality", "80", "-thumbnail", "3x3"], size: [3, 2] },
    { options: ["-negate"], size: [6, 4] },
    { options: ["-auto-level"], size: [6, 4] },
    { options: ["-auto-gamma"], size: [6, 4] },
    { options: ["-auto-orient"], size: [6, 4] },
    { options: ["-trim"], size: [2, 2] },
    { options: ["-crop", "3x2+0+0"], size: [3, 2] },
    { options: ["-bordercolor", "red", "-border", "2"], size: [10, 8] },
    { options: ["-colorspace", "gray"], size: [6, 4] },
    { options: ["-blur", "0x1"], size: [6, 4] },
    { options: ["-resize", "50%", "-rotate", "90"], size: [2, 3] }
];

for (const mode of ["buffered", "retained", "sync", "convert", "magick-convert", "magick-convert-buffered", "magick-convert-sync"] as const) {
    it.each(cases)(`applies legacy leading operators through ${mode}: $options`, async ({ options, size }) => {
        const files = new Map([["in.ppm", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", input);
        const args = [...options, "in.ppm", "out.png"];
        let result;
        if (mode === "convert" || mode === "magick-convert") {
            const argumentValues = createCommandArguments(mode === "convert" ? args : ["convert", ...args]);
            let stderr = "";
            result = await (mode === "convert" ? createConvertCommand() : createMagickCommand()).execute({
                command: mode === "convert" ? "convert" : "magick", args: argumentValues.args, argumentValues,
                fs:fs, cwd: "/", env: {}, signal: new AbortController().signal,
                stdin: (async function* () {})(), stdout: { async write() {} },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            expect(stderr).toBe("");
        } else result = mode === "sync" ? runConvertCliSync(args, files)
            : mode === "magick-convert-sync" ? runMagickCliSync(["convert", ...args], files)
            : mode === "magick-convert-buffered" ? await runMagickCli(["convert", ...args], files)
            : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(mode === "retained" || mode === "convert" || mode === "magick-convert" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
        expect([output.width, output.height]).toEqual(size);
        const control = new Map([["in.ppm", input]]);
        expect(runMagickCliSync(["in.ppm", ...options, "out.png"], control).exitCode).toBe(0);
        expect(output.data).toEqual(decodeImage(control.get("out.png")!).data);
        if (options[0] === "-colorspace") expect(output.space).toBe("b-w");
    });
}

for (const retained of [false, true]) it(`keeps magick strict before the first image (retained=${retained})`, async () => {
    const files = new Map([["in.ppm", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", input);
    const result = await runMagickCli(["-resize", "50%", "in.ppm", "out.png"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no images found for operation '-resize'");
});

// Native ImageMagick 7 legacy convert keeps settings before reads and applies
// leading operators once to every consecutive input, before later operators.
for (const retained of [false, true]) it.each([
    { args: ["-resize", "50%", "-size", "6x4", "xc:red", "xc:blue"], text: "3x2 3x2 " },
    { args: ["-resize", "50%", "-size", "6x4", "xc:red", "-rotate", "90", "xc:blue"], text: "2x3 6x4 " },
    { args: ["-set", "option:target", "50%", "-resize", "%[option:target]", "in.ppm"], text: "3x2 " },
    { args: ["-strip", "-set", "comment", "hello", "in.ppm"], text: "6x4 " },
])(`preserves legacy input/settings/operator order (retained=${retained}): $args`, async ({ args, text }) => {
    const files = new Map([["in.ppm", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", input);
    const result = await runConvertCli([...args, "-format", "%wx%h ", "info:"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: text });
});

for (const retained of [false, true]) it.each(["-", "ppm:-", "--"])(`supports leading operators with stdin and literal filenames: %s (retained=${retained})`, async source => {
    const files = new Map([["-resize", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/-resize", input);
    const result = await runConvertCli(["-resize", "50%", ...(source === "--" ? ["--", "-resize"] : [source]), "out.png"], retained ? { filesystem: fs, cwd: "/" } : files, input);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
    expect([output.width, output.height]).toEqual([3, 2]);
});

for (const retained of [false, true]) it.each([
    ["-resize", "50%", "missing.png"],
    ["-resize", "nonsense", "in.ppm"],
    ["-resize", "50%"],
    ["-resize"]
])(`preserves output on failed legacy conversion (retained=${retained}): %s`, async (...args) => {
    const keep = new TextEncoder().encode("KEEP"), files = new Map([["in.ppm", input], ["out.png", keep]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
    const result = await runConvertCli([...args, "out.png"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).not.toBe(0);
    expect(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")).toEqual(keep);
});

for (const retained of [false, true]) it(`creates the reported stripped JPEG thumbnail (retained=${retained})`, async () => {
    const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(runMagickCliSync(["rose:", "-set", "comment", "remove me", "in.miff"], files).exitCode).toBe(0);
    await writeFuseFile(fs, "/in.miff", files.get("in.miff")!);
    const result = await runConvertCli(["-strip", "-quality", "80", "-thumbnail", "35x35", "in.miff", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!;
    expect(runMagickCliSync(["out.jpg", "-format", "%wx%h|%c|%Q", "info:"], new Map([["out.jpg", bytes]])))
        .toMatchObject({ exitCode: 0, stdout: "35x23||80", stderr: "" });
});
