import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including order and final newline.
const expected = { exitCode: 0, stdout: "FloatingPoint\nSigned\nUnsigned\n", stderr: "" };

it.each(["QuantumFormat", "quantumformat"])("lists %s without image input through sync and async CLI routes", async category => {
    const args = ["-list", category];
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

it("keeps unknown list categories failing", async () => {
    const args = ["-list", "NotAListName"];
    const result = { exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" };
    expect(runMagickCliSync(args, new Map())).toEqual(result);
    expect(await runMagickCli(args, new Map())).toEqual(result);
});

it.each([29, 30])("honors a %i-byte output budget for -list QuantumFormat", async limit => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    let stdout = "", stderr = "", outputBytes = 0;
    const refusal = new Error("output limit exceeded");
    const context: CommandContext = {
        command: "magick", args: ["-list", "QuantumFormat"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            outputBytes += bytes.length;
            if (outputBytes > limit) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    };
    if (limit === 30) {
        expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected.stdout);
    } else {
        await expect(createMagickCommand().execute(context)).rejects.toBe(refusal);
        expect(stdout).toBe("");
    }
    expect(outputBytes).toBe(30);
    expect(stderr).toBe("");
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
