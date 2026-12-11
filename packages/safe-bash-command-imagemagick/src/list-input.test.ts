import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 treats --list as an input filename.

    it.each([
        { name: "bare filename", args: ["--list", "-format", "%wx%h", "info:"], readable: true, exitCode: 0, stdout: "1x1", stderr: "" },
        { name: "relative filename", args: ["./--list", "-format", "%wx%h", "info:"], readable: true, exitCode: 0, stdout: "1x1", stderr: "" },
        { name: "missing filename", args: ["--list", "Metric"], readable: false, exitCode: 1, stdout: "", stderr: expect.stringContaining("unable to open image '--list'") },
        { name: "single-dash query", args: ["-list", "Metric"], readable: true, exitCode: 0, stdout: "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n", stderr: "" }
    ])(`sync: $name`, async ({ args, readable, exitCode, stdout, stderr }) => {

        const files = new Map<string, Uint8Array>();
        if (readable) {
            const bytes = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");

            files.set(args[0] === "./--list" ? "./--list" : "--list", bytes);
        }
        {
            const result = runMagickCliSync(args, files);
            expect(result).toEqual({ exitCode, stdout, stderr });
        }
    });
