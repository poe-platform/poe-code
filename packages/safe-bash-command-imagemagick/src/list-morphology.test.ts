import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded from ImageMagick 7.1.2-35 Q16-HDRI, including the terminal newline.
const expected = { exitCode: 0, stdout: "Correlate\nConvolve\nDilate\nErode\nClose\nOpen\nDilateIntensity\nErodeIntensity\nCloseIntensity\nOpenIntensity\nDilateI\nErodeI\nCloseI\nOpenI\nSmooth\nEdgeOut\nEdgeIn\nEdge\nTopHat\nBottomHat\nHmt\nHitNMiss\nHitAndMiss\nThinning\nThicken\nDistance\nIterativeDistance\n", stderr: "" };

it.each(["Morphology", "morphology"])("lists %s without image input through sync and async CLI routes", async category => {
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

it.each([
    { category: "Gravity", exitCode: 0, stdout: "None\nCenter\nEast\nForget\nNorthEast\nNorth\nNorthWest\nSouthEast\nSouth\nSouthWest\nWest\n", stderr: "" },
    { category: "NotAListName", exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" }
])("preserves -list $category", async ({ category, ...result }) => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-list", category], files)).toEqual(result);
    expect(await runMagickCli(["-list", category], files)).toEqual(result);
    expect(files.size).toBe(0);
});

it.each([242, 243])("respects a %i-byte command output budget", async maxBytes => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "Morphology"]);
    const refusal = new Error("output byte limit exceeded");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > maxBytes) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } }
    });
    if (maxBytes < 243) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected.stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
