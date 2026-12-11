import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCliSync } from "./index.js";

    for (const option of ["-colorspace", "-quantize"]) {
        it.each(["Rec601Luma", "Rec709Luma", "rec601luma", "REC709LUMA"])(`sync: rejects ${option} %s without publishing pixels`, async space => {
            for (const destination of ["rgb:-", "rgb:/out"]) {
                const sentinel = Buffer.from("KEEP");
                const files = new Map<string, Uint8Array>([["/out", sentinel]]);

                const args = ["xc:red", option, space, ...(option === "-quantize" ? ["-colors", "2"] : []), "-depth", "8", destination];

                const result = runMagickCliSync(args, files);
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain("unrecognized colorspace");
                expect(result.stderr).toContain(space);
                expect(result.stdout).toBe("");
                const output = files.get("/out")!;
                expect(Buffer.from(output)).toEqual(sentinel);
            }
        });
    }

it.each([
    ["-intensity", "Rec601Luma", "-colorspace", "Gray"],
    ["-intensity", "Rec709Luma", "-colorspace", "Gray"],
    ["-grayscale", "Rec601Luma"],
    ["-grayscale", "Rec709Luma"],
    ["-colorspace", "Rec601YCbCr"],
    ["-colorspace", "Rec709YCbCr"],
    ["-quantize", "Rec601YCbCr", "-colors", "2"],
    ["-quantize", "Rec709YCbCr", "-colors", "2"],
].map(options => ({ options })))("accepts valid intensity methods and colorspaces: $options", async ({ options }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = ["xc:red", ...options, "-depth", "8", "rgb:/out"];
    let stderr = "";
    const result = await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const output = await readFuseFile(fs, "/out");
    expect(output).toHaveLength(3);
    if (options[1]!.endsWith("Luma")) {
        expect([...output]).toEqual(Array(3).fill(options[0] === "-grayscale" && options[1] === "Rec601Luma" ? 76 : 54));
    }
});
