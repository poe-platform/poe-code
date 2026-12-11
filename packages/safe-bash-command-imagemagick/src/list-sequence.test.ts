import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const metrics = "AE\nDPC\nDSSIM\nFuzz\nMAE\nMEPP\nMSE\nNCC\nPAE\nPDC\nPHASE\nPHASH\nPSNR\nRMSE\nSSIM\n";

    it.each([
        { args: ["xc:red", "-depth", "8", "-write", "rgb:pixels", "-list", "Metric", "-format", "OK", "info:"], stdout: metrics + "OK", write: true, code: 0 },
        { args: ["xc:red", "-list", "NotAList", "info:"], stdout: "", write: false, code: 1 },
        { args: ["-madeup", "-list", "Metric"], stdout: "", write: false, code: 11 },
        { args: ["-list", "Metric"], stdout: metrics, write: false, code: 0 },
        { args: ["xc:red", "-format", "BEFORE", "-write", "info:", "-list", "Metric", "-list", "Metric", "-format", "AFTER", "info:"], stdout: "BEFORE" + metrics + metrics + "AFTER", write: false, code: 0 },
        { args: ["xc:red", "-set", "label", "-list", "-format", "%[label]", "info:"], stdout: "-list", write: false, code: 0 }
    ])(`sync: executes list in order: $args`, async ({ args, stdout: expected, write, code }) => {

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(code);
        expect(result.stdout).toBe(expected);
        if (code) expect(result.stderr).toContain(code === 11 ? "unrecognized option '-madeup'" : "unrecognized list type");
        else expect(result.stderr).toBe("");
        if (write) expect(Array.from(files.get("pixels")!)).toEqual([255, 0, 0]);
    });
