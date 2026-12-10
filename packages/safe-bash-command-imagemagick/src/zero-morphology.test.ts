import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli } from "./index.js";

// Full pixel expectations from native ImageMagick for a block with a one-pixel tail.
const expected = {
    "Erode": [
        "0000000000000000",
        "0000000000000000",
        "0000000000000000",
        "0001111111110000",
        "0001111111110000",
        "0001111111111000",
        "0001111111110000",
        "0001111111110000",
        "0000000000000000",
        "0000000000000000",
        "0000000000000000",
        "0000000000000000"
    ],
    "Dilate": [
        "0000000000000000",
        "0011111111111000",
        "0111111111111100",
        "0111111111111100",
        "0111111111111111",
        "0111111111111111",
        "0111111111111111",
        "0111111111111100",
        "0111111111111100",
        "0011111111111000",
        "0000000000000000",
        "0000000000000000"
    ],
    "Open": [
        "0000000000000000",
        "0000000000000000",
        "0001111111110000",
        "0011111111111000",
        "0011111111111000",
        "0011111111111100",
        "0011111111111000",
        "0011111111111000",
        "0001111111110000",
        "0000000000000000",
        "0000000000000000",
        "0000000000000000"
    ],
    "Close": [
        "0000000000000000",
        "0000000000000000",
        "0011111111111000",
        "0011111111111000",
        "0011111111111100",
        "0011111111111111",
        "0011111111111100",
        "0011111111111000",
        "0011111111111000",
        "0000000000000000",
        "0000000000000000",
        "0000000000000000"
    ]
};
for (const mode of ["command", "buffered", "retained"] as const)
for (const [method, rows] of Object.entries(expected))
it.each(["3x3: 0,1,0 1,1,1 0,1,0", "3x3:0,1,0,1,1,1,0,1,0"])(`excludes zero cells for ${method} (${mode}): %s`, async kernel => {
    const pixels = new Uint8Array(16 * 12 * 4);
    for (let y = 0; y < 12; y++) for (let x = 0; x < 16; x++) {
        const value = (x >= 2 && x <= 12 && y >= 2 && y <= 8) || (x >= 12 && y === 5) ? 255 : 0;
        pixels.set([value, value, value, 255], (y * 16 + x) * 4);
    }
    const input = await sharp(pixels, { raw: { width: 16, height: 12, channels: 4 } }).png().toBuffer();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/in.png", input]]);
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", "-morphology", method, kernel, "/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} },
    }) : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png"));
    expect(Array.from(output.data)).toEqual(rows.flatMap(row => Array.from(row).flatMap(cell => {
        const value = Number(cell) * 255;
        return [value, value, value, 255];
    })));
});
