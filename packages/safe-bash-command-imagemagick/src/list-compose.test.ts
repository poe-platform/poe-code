import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the terminal newline.
const expected = { exitCode: 0, stdout: "Atop\nBlend\nBlur\nBumpmap\nChangeMask\nClear\nColorBurn\nColorDodge\nColorize\nCopyAlpha\nCopyBlack\nCopyBlue\nCopy\nCopyCyan\nCopyGreen\nCopyMagenta\nCopyRed\nCopyYellow\nDarken\nDarkenIntensity\nDifference\nDisplace\nDissolve\nDistort\nDivideDst\nDivideSrc\nDstAtop\nDst\nDstIn\nDstOut\nDstOver\nExclusion\nFreeze\nHardLight\nHardMix\nHue\nIn\nIntensity\nInterpolate\nLightenIntensity\nLighten\nLinearBurn\nLinearDodge\nLinearLight\nLuminize\nMathematics\nMinusDst\nMinusSrc\nModulate\nModulusAdd\nModulusSubtract\nMultiply\nNegate\nNone\nOut\nOverlay\nOver\nPegtopLight\nPinLight\nPlus\nReflect\nReplace\nRMSE\nSaturate\nScreen\nSaliencyBlend\nSeamlessBlend\nSoftBurn\nSoftDodge\nSoftLight\nSrcAtop\nSrcIn\nSrcOut\nSrcOver\nSrc\nStamp\nStereo\nVividLight\nXor\n", stderr: "" };

it.each(["Compose", "compose"])("lists %s without input images or filesystem writes", async (category) => {
    const argv = ["-list", category];
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(argv, files)).toEqual(expected);
    expect(await runConvertCli(argv, files)).toEqual(expected);
    expect(files.size).toBe(0);

    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves the command output writer's byte limit", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "Compose"]);
    const failure = new Error("output byte limit");
    await expect(createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {},
        fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { if (bytes.length > 685) throw failure; } },
        stderr: { async write() {} },
    })).rejects.toBe(failure);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
