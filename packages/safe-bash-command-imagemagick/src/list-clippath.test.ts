import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including the final newline.
it.each(["ClipPath", "clippath"])("lists %s without image input", async (category) => {
    const args = ["-list", category];
    const expected = { exitCode: 0, stdout: "ObjectBoundingBox\nUserSpace\nUserSpaceOnUse\n", stderr: "" };
    const files = new Map<string, Uint8Array>();
    expect(runConvertCliSync(args, files)).toEqual(expected);
    expect(runMagickCliSync(args, files)).toEqual(expected);
    expect(await runConvertCli(args, files)).toEqual(expected);
    expect(await runMagickCli(args, files)).toEqual(expected);
    expect(files.size).toBe(0);

    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    expect(await runConvertCli(args, { filesystem, cwd: "/" })).toEqual(expected);
    expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
});

it.each([
    { category: "Gravity", exitCode: 0, stdout: "None\nCenter\nEast\nForget\nNorthEast\nNorth\nNorthWest\nSouthEast\nSouth\nSouthWest\nWest\n", stderr: "" },
    { category: "NotAListName", exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" }
])("preserves -list $category", async ({ category, ...expected }) => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-list", category], files)).toEqual(expected);
    expect(await runMagickCli(["-list", category], files)).toEqual(expected);
    expect(files.size).toBe(0);
});
