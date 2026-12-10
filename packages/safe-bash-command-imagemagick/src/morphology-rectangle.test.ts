import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

// Rectangle bounds from ImageMagick 7.1.2 for a central white dot.
for (const mode of ["command", "buffered", "retained"] as const)
for (const method of ["Dilate", "Erode"] as const)
it.each([
    ["Rectangle:5x1", 2, 4, 6, 4],
    ["Rectangle:1x5", 4, 2, 4, 6],
    ["Rectangle:3x2", 3, 4, 5, 5],
    ["Rectangle:4x2+1+0", 3, 4, 6, 5],
    ["Rectangle:4x2+3+1", 1, 3, 4, 4],
    ["Rectangle:1x1", 4, 4, 4, 4],
    ["Rectangle:3x3", 3, 3, 5, 5],
    ["Rectangle", 3, 3, 5, 5],
    ["Rectangle:5", 2, 2, 6, 6],
    ["Rectangle:x5", 2, 2, 6, 6],
    ["Rectangle:3x5+0", 4, 2, 6, 6],
    ["5x1:1,1,1,1,1", 2, 4, 6, 4],
] as const)(`${mode}: ${method} honors %s dimensions and origin`, async (kernel, left, top, right, bottom) => {
    // Erosion of a black dot on white reflects the dilation footprint.
    const erode = method === "Erode";
    const pixels = new Uint8Array(9 * 9 * 4).fill(erode ? 255 : 0);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    pixels.set(erode ? [0, 0, 0, 255] : [255, 255, 255, 255], 40 * 4);
    const input = await sharp(pixels, { raw: { width: 9, height: 9, channels: 4 } }).png().toBuffer();
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", "-morphology", method, kernel, "/out.png"];
    const stderr: string[] = [];
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async chunk => { stderr.push(String(chunk)); } },
    }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(stderr).toEqual([]);
    const output = decodeImage(mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
    const expected = new Uint8Array(pixels.length);
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
        const dx = erode ? 8 - x : x, dy = erode ? 8 - y : y;
        const inside = dx >= left && dx <= right && dy >= top && dy <= bottom;
        const value = inside !== erode ? 255 : 0;
        expected.set([value, value, value, 255], (y * 9 + x) * 4);
    }
    expect(output.data).toEqual(expected);
});
