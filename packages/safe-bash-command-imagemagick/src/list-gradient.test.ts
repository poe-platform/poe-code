import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import type { CommandContext } from "safe-bash-contracts/command";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including the final newline.
for (const category of ["Gradient", "gradient"]) {
    it(`lists ${category} without image input through sync and async CLI routes`, async () => {
        const args = ["-list", category];
        const expected = { exitCode: 0, stdout: "Linear\nRadial\n", stderr: "" };
        const files = new Map<string, Uint8Array>();
        expect(runConvertCliSync(args, files)).toEqual(expected);
        expect(runMagickCliSync(args, files)).toEqual(expected);
        expect(await runConvertCli(args, files)).toEqual(expected);
        expect(await runMagickCli(args, files)).toEqual(expected);
        expect(files.size).toBe(0);

        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual(expected);
        expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
    });
}

it.each([
    { category: "Gravity", exitCode: 0, stdout: "None\nCenter\nEast\nForget\nNorthEast\nNorth\nNorthWest\nSouthEast\nSouth\nSouthWest\nWest\n", stderr: "" },
    { category: "NotAListName", exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" }
])("preserves -list $category", async ({ category, ...expected }) => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-list", category], files)).toEqual(expected);
    expect(await runMagickCli(["-list", category], files)).toEqual(expected);
    expect(files.size).toBe(0);
});

it.each([13, 14])("honors a %i-byte output budget for -list Gradient", async limit => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let stdout = "", stderr = "", outputBytes = 0;
    const refusal = new Error("output limit exceeded");
    const context: CommandContext = {
        command: "magick", args: ["-list", "Gradient"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            outputBytes += bytes.length;
            if (outputBytes > limit) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    };
    if (limit === 14) {
        expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
        expect(stdout).toBe("Linear\nRadial\n");
    } else {
        await expect(createMagickCommand().execute(context)).rejects.toBe(refusal);
        expect(stdout).toBe("");
    }
    expect(outputBytes).toBe(14);
    expect(stderr).toBe("");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
