import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import type { CommandContext } from "safe-bash-contracts/command";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including order and final newline.
const illuminants = "A\nB\nC\nD50\nD55\nD65\nD75\nE\nF2\nF7\nF11\n";

it.each(["Illuminant", "illuminant"])("lists %s without image input through sync and async CLI routes", async category => {
    const args = ["-list", category];
    const expected = { exitCode: 0, stdout: illuminants, stderr: "" };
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

it.each([33, 34])("honors a %i-byte output budget for -list Illuminant", async limit => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let stdout = "", stderr = "", outputBytes = 0;
    const refusal = new Error("output limit exceeded");
    const context: CommandContext = {
        command: "magick", args: ["-list", "Illuminant"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            outputBytes += bytes.length;
            if (outputBytes > limit) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    };
    if (limit === 34) {
        expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
        expect(stdout).toBe(illuminants);
    } else {
        await expect(createMagickCommand().execute(context)).rejects.toBe(refusal);
        expect(stdout).toBe("");
    }
    expect(outputBytes).toBe(34);
    expect(stderr).toBe("");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
