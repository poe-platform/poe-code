import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, excluding its installation-specific preamble.
const thresholds = `Map              Alias        Description
----------------------------------------------------
threshold        1x1          Threshold 1x1 (non-dither)
checks           2x1          Checkerboard 2x1 (dither)
o2x2             2x2          Ordered 2x2 (dispersed)
o3x3             3x3          Ordered 3x3 (dispersed)
o4x4             4x4          Ordered 4x4 (dispersed)
o8x8             8x8          Ordered 8x8 (dispersed)
h4x4a            4x1          Halftone 4x4 (angled)
h6x6a            6x1          Halftone 6x6 (angled)
h8x8a            8x1          Halftone 8x8 (angled)
h4x4o                         Halftone 4x4 (orthogonal)
h6x6o                         Halftone 6x6 (orthogonal)
h8x8o                         Halftone 8x8 (orthogonal)
h16x16o                       Halftone 16x16 (orthogonal)
c5x5b            c5x5         Circles 5x5 (black)
c5x5w                         Circles 5x5 (white)
c6x6b            c6x6         Circles 6x6 (black)
c6x6w                         Circles 6x6 (white)
c7x7b            c7x7         Circles 7x7 (black)
c7x7w                         Circles 7x7 (white)
`;

    it.each([
        ...["Threshold", "threshold", "tHrEsHoLd"].map(category => ({ category, exitCode: 0, stdout: thresholds, stderr: "" })),
        { category: "Thresholds", exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'Thresholds'\n" },
        { category: "NotAListName", exitCode: 1, stdout: "", stderr: "magick: unrecognized list type '-list' 'NotAListName'\n" },
        { category: "Metric", exitCode: 0, stdout: "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n", stderr: "" },
    ])(`handles -list $category without image input`, async ({ category, ...expected }) => {
        const args = ["-list", category];
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>();
        {
            const result = runMagickCliSync(args, files);
            expect(result).toEqual(expected);
            expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual(expected);
        }
        expect(files.size).toBe(0);
        expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
    });

// Recorded ImageMagick 7.1.2-35 category names and ordering.
const nativeCategories = "Align\nAlpha\nAutoThreshold\nBoolean\nCache\nChannel\nClass\nCLI\nClipPath\nCoder\nColor\nColorspace\nCommand\nCompliance\nComplex\nCompose\nCompress\nConfigure\nDataType\nDebug\nDecoration\nDelegate\nDirection\nDispose\nDistort\nDither\nEndian\nEvaluate\nFillRule\nFilter\nFont\nFormat\nFunction\nGradient\nGravity\nIlluminant\nIntensity\nIntent\nInterlace\nInterpolate\nKernel\nLayers\nLineCap\nLineJoin\nList\nLocale\nLogEvent\nLog\nMagic\nMethod\nMetric\nMime\nMode\nMorphology\nModule\nNoise\nOrientation\nPagesize\nPixelChannel\nPixelIntensity\nPixelMask\nPixelTrait\nPolicy\nPolicyDomain\nPolicyRights\nPreview\nPrimitive\nQuantumFormat\nResource\nShuffle\nSparseColor\nStatistic\nStorage\nStretch\nStyle\nThreshold\nTool\nType\nUnits\nValidate\nVirtualPixel\nWeight\nWordBreak\n".trimEnd().split("\n");

it("lists every supported portable category in native order, with no unavailable categories", () => {
    const files = new Map<string, Uint8Array>();
    const supported = nativeCategories.filter(category => runMagickCliSync(["-list", category], files).exitCode === 0);
    expect(supported).toContain("Gravity");
    expect(supported).toContain("Colorspace");
    expect(supported).not.toContain("Delegate");
    const result = runMagickCliSync(["-list", "List"], files);
    expect(result).toEqual({ exitCode: 0, stdout: supported.join("\n") + "\n", stderr: "" });
    for (const category of result.stdout.trimEnd().split("\n")) {
        expect(runMagickCliSync(["-list", category], files)).toMatchObject({ exitCode: 0, stderr: "" });
    }
    expect(files.size).toBe(0);
});

it.each(["List", "list", "lIsT"])("lists %s identically through sync and async APIs without filesystem access", async category => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const forbiddenAccess = vi.fn(() => { throw new Error("listing must not access image files or host configuration"); });
    const files = new Map<string, Uint8Array>();
    const sync = runMagickCliSync(["-list", category], new Proxy(files, { get: forbiddenAccess }));
    const asyncResult = await runMagickCli(["-list", category], {
        filesystem: new Proxy(filesystem, { get: forbiddenAccess }), cwd: "/"
    });
    expect(asyncResult).toEqual(sync);
    expect(sync).toMatchObject({ exitCode: 0, stderr: "" });
    expect(sync.stdout.length).toBeGreaterThan(0);
    expect(sync.stdout.length).toBeLessThanOrEqual(703);
    expect(forbiddenAccess).not.toHaveBeenCalled();
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
});
