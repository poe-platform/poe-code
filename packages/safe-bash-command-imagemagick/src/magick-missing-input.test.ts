import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35; omit native C source locations.
const expected = {
    exitCode: 1,
    stdout: "",
    stderr: "magick: unable to open image 'missing.png': No such file or directory\n"
};
const inputs = [["missing.png", "out.png"], ["-read", "missing.png", "out.png"]];

it.each(inputs)("reports the missing input reason without creating output in memory", async (...args) => {
    const files = new Map<string, Uint8Array>();
    expect(await runMagickCli(args, files)).toEqual(expected);
    expect(files.size).toBe(0);
    expect(runMagickCliSync(args, files)).toEqual(expected);
    expect(files.size).toBe(0);
});

it.each(inputs)("reports the missing input reason without publishing filesystem output", async (...args) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const before = await readFuseDirectory(filesystem, "/");
    expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(filesystem, "/")).toEqual(before);
});
