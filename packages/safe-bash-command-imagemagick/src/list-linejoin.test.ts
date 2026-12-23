import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including order and final newline.
const lineJoins = "Bevel\nMiter\nRound\n";

it.each(["LineJoin", "linejoin"])("lists %s without image input through sync and async CLI routes", async category => {
    const args = ["-list", category];
    const expected = { exitCode: 0, stdout: lineJoins, stderr: "" };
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

it.each([17, 18])("respects a %i-byte command output budget for -list LineJoin", async maxBytes => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const refusal = new Error("output byte limit exceeded");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: ["-list", "LineJoin"], cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > maxBytes) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } },
    });
    if (maxBytes < 18) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(lineJoins);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
