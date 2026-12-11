import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const metrics = "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n";

    it.each([
        { args: ["xc:red", "-format", "-list", "info:"], stdout: "-list" },
        { args: ["xc:red", "-print", "-list", "null:"], stdout: "-list" },
        { args: ["xc:red", "-format", "list", "info:"], stdout: "list" },
        { args: ["xc:red", "-format", "saved", "-print", "-list", "info:"], stdout: "-listsaved" },
        { args: ["-size", "2x1", "xc:red", "-print", "%wx%h;", "-resize", "1x1!", "-print", "%wx%h;", "null:"], stdout: "2x1;1x1;" },
        { args: ["xc:red", "xc:blue", "-print", "%n:%w", "null:"], stdout: "2:1" },
        { args: ["identify", "-format", "-list", "xc:red"], stdout: "-list" },
        { args: ["identify", "--format", "-list", "xc:red"], stdout: "-list" },
        { args: ["xc:red", "-print", "list", "null:"], stdout: "list" },
        { args: ["-list", "Metric"], stdout: metrics },
        { args: ["identify", "-format", "-format", "-list", "Metric"], stdout: metrics },
        { args: ["identify", "-format", "--", "-list", "Metric"], stdout: metrics }
    ])(`sync respects option argument positions: $args`, async ({ args, stdout }) => {

        const expected = { exitCode: 0, stdout, stderr: "" };
        {
            const result = runMagickCliSync(args, new Map());
            expect(result).toEqual(expected);
        }
    });
