import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runCompareCli, runCompareCliSync, runMagickCli } from "./index.js";

// Recorded with ImageMagick 7.1.2-35; omit native C source locations.
const expected = {
    exitCode: 2,
    stdout: "",
    stderr: "compare: unable to open image 'ref.png': No such file or directory\n"
        + "compare: unable to open image 'cand.png': No such file or directory\n"
        + "compare: missing an image filename `cand.png'\n"
};
const args = ["ref.png", "cand.png", "diff.png"];

it("retains both missing-file errors and the terminal diagnostic in memory", async () => {
    const files = new Map<string, Uint8Array>();
    expect(await runCompareCli(args, files)).toEqual(expected);
    expect(files.size).toBe(0);
    expect(runCompareCliSync(args, files)).toEqual(expected);
    expect(files.size).toBe(0);
    expect(await runMagickCli(["compare", ...args], files)).toEqual(expected);
    expect(files.size).toBe(0);
});

it("retains all three diagnostics without publishing a diff in the filesystem", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const before = await readFuseDirectory(filesystem, "/");
    expect(await runCompareCli(args, { filesystem, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(filesystem, "/")).toEqual(before);
});
