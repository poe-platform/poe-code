import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { args: ["-list"], exitCode: 1, stdout: expect.stringContaining("Usage: magick"), stderr: "magick: invalid argument for option '-list'\n" },
        { args: ["-list", "Metric"], exitCode: 0, stdout: "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n", stderr: "" },
        { args: ["-list", "List"], exitCode: 0, stdout: "color\nconfigure\ndelegate\nfont\nformat\nlocale\nlog\nmagic\nmodule\nresource\nthreshold\ntype\n", stderr: "" }
    ])(`sync: requires an explicit list category: $args`, async ({ args, ...expected }) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        const output = { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
        expect(output).toEqual(expected);
        if (expected.exitCode) expect(output.stdout).toContain("Version: ImageMagick");
        expect(files.size).toBe(0);
        expect(await readFuseDirectory(fs, "/")).toEqual([]);
    });
