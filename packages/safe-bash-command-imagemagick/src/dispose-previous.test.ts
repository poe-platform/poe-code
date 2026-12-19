import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";

// ImageMagick 7.1.2-35 DisposeImages repeats the first frame and its timing.
for (const retained of [false, true])
for (const output of ["rgba:-", "out.gif"])
it.each([
    { disposal: "Previous", pixel: "ffffff00", alpha: 0 },
    { disposal: "None", pixel: "ff0000ff", alpha: 255 },
    { disposal: "Background", pixel: "ff000000", alpha: 0 },
])(`Dispose $disposal preserves both canvases (${output}, retained=${retained})`, async ({ disposal, pixel, alpha }) => {
    const files = new Map<string, Uint8Array>();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const result = await runConvertCli([
        "-size", "2x1", "-dispose", disposal, "-delay", "7", "xc:red", "-delay", "13", "xc:blue",
        "-layers", "Dispose", "-depth", "8", output,
    ], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    if (output === "rgba:-") {
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(pixel.repeat(4));
    } else {
        const bytes = retained ? await readFuseFile(fs, "/out.gif") : files.get(output)!;
        const image = decodeImage(bytes, { animated: true });
        expect(image).toMatchObject({ width: 2, pageHeight: 1, delay: [70, 70] });
        expect(Array.from(image.data.filter((_, index) => index % 4 === 3))).toEqual([alpha, alpha, alpha, alpha]);
        if (alpha) expect(Buffer.from(image.data).toString("hex")).toBe(pixel.repeat(4));
    }
});

// Hand-encoded GIF89a: red/blue palette, Previous first frame, then blue.
for (const retained of [false, true])
for (const transparent of [false, true])
it.each([
    { name: "full", rectangle: "0000000002000100", pixels: "0453" },
    { name: "offset", rectangle: "0100000001000100", pixels: "4401" },
])(`Dispose retains the initial canvas for a $name GIF (transparent=${transparent}, retained=${retained})`, async ({ rectangle, pixels }) => {
    const input = Buffer.from("47494638396102000100800000ff00000000ff"
        + `21f904${transparent ? "0d" : "0c"}070000002c${rectangle}000202${pixels}00`
        + "21f904040d0000002c00000000020001000002020c53003b", "hex");
    const files = new Map([["in.gif", new Uint8Array(input)]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", input);
    const result = await runConvertCli(["in.gif", "-layers", "Dispose", "-depth", "8", "rgba:-"],
        retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdoutBytes).toHaveLength(16);
    expect(Array.from(result.stdoutBytes!.filter((_, index) => index % 4 === 3))).toEqual([0, 0, 0, 0]);
});
