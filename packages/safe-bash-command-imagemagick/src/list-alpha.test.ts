import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the final newline.
const alpha = "Activate\nAssociate\nBackground\nCopy\nDeactivate\nDiscrete\nDisassociate\nExtract\nOff\nOffIfOpaque\nOn\nOpaque\nRemove\nSet\nShape\nTransparent\n";

it.each(["Alpha", "alpha"])("lists %s without image input or filesystem writes", async category => {
    const args = ["-list", category];
    const expected = { exitCode: 0, stdout: alpha, stderr: "" };
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());

    expect(runConvertCliSync(args, files)).toEqual(expected);
    expect(runMagickCliSync(args, files)).toEqual(expected);
    expect(await runConvertCli(args, files)).toEqual(expected);
    expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual(expected);
    expect(files.size).toBe(0);
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
});

it.each([130, 131])("honors a %i-byte stdout limit for Alpha", async limit => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "Alpha"]);
    const refusal = new Error("output byte limit");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > limit) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() {} }
    });
    if (limit < 131) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(alpha);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
