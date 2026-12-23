import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the terminal newline.
const expected = { exitCode: 0, stdout: "Background\nBlack\nCheckerTile\nDither\nEdge\nGray\nHorizontalTile\nHorizontalTileEdge\nMirror\nNone\nRandom\nTile\nTransparent\nVerticalTile\nVerticalTileEdge\nWhite\n", stderr: "" };

it.each(["VirtualPixel", "virtualpixel", "virtual-pixel"])("lists %s without input images or filesystem writes", async (category) => {
    const argv = ["-list", category];
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(argv, files)).toEqual(expected);
    expect(await runConvertCli(argv, files)).toEqual(expected);
    expect(files.size).toBe(0);

    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([151, 152])("respects a %i-byte command output budget", async (maxBytes) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "VirtualPixel"]);
    const refusal = new Error("output byte limit exceeded");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > maxBytes) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } },
    });
    if (maxBytes < 152) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected.stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([
    ["Gravity", { exitCode: 0, stdout: "None\nCenter\nEast\nForget\nNorthEast\nNorth\nNorthWest\nSouthEast\nSouth\nSouthWest\nWest\n", stderr: "" }],
    ["NotAListName", { exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" }],
] as const)("preserves -list %s", async (category, result) => {
    const argv = ["-list", category];
    expect(runMagickCliSync(argv, new Map())).toEqual(result);
    expect(await runConvertCli(argv, new Map())).toEqual(result);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(result);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
