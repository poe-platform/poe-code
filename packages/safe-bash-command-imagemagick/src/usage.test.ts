import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";

import * as raster from "./image-raster.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Portable lines recorded from ImageMagick 7.1.2-35; omit host details and unsupported scripts.
const stdout = `Usage: magick tool [ {option} | {image} ... ] {output_image}
Usage: magick [ {option} | {image} ... ] {output_image}
       magick -help | -version | -usage | -list {option}

All options are performed in a strict 'as you see them' order
You must read-in images before you can operate on them.

For more information on usage, options, examples, and techniques
see the ImageMagick website at    https://imagemagick.org
`;
const expected = { exitCode: 0, stdout, stderr: "" };

it("returns portable standalone usage through sync, async and filesystem runners without decoding", async () => {
    const decode = vi.spyOn(raster, "decodeMagickImage");
    onTestFinished(() => decode.mockRestore());
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-usage"], files)).toEqual(expected);
    expect(await runMagickCli(["-usage"], files)).toEqual(expected);
    expect(files.size).toBe(0);

    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(["-usage"], { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    // A standalone query must not even inspect filesystem or stdin capabilities.
    expect(await runMagickCli(["-usage"], {
        get filesystem(): never { throw new Error("unexpected filesystem access"); },
        get stdin(): never { throw new Error("unexpected stdin access"); },
        cwd: "/",
    })).toEqual(expected);
    expect(decode).not.toHaveBeenCalled();
});

it("retains errors for unknown options and non-standalone usage", async () => {
    for (const argv of [["-not-an-option", "null:"], ["-usage", "null:"]]) {
        const files = new Map<string, Uint8Array>();
        const expected = { exitCode: 11, stdout: "", stderr: `magick: unrecognized option '${argv[0]}'\n` };
        expect(runMagickCliSync(argv, files)).toEqual(expected);
        expect(await runMagickCli(argv, files)).toEqual(expected);
        expect(files.size).toBe(0);
    }
});

it.each([false, true])("respects command output limits (enough=%s)", async enough => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-usage"]);
    const refusal = new Error("output byte limit exceeded");
    const maxBytes = new TextEncoder().encode(stdout).length - (enough ? 0 : 1);
    let output = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { yield await Promise.reject(new Error("unexpected stdin read")); })(),
        stdout: { async write(bytes) {
            if (output.length + bytes.length > maxBytes) throw refusal;
            output += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } },
    });
    if (enough) {
        expect(await result).toEqual({ exitCode: 0 });
        expect(output).toBe(stdout);
    } else {
        await expect(result).rejects.toBe(refusal);
        expect(output).toBe("");
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
