import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit channel output.
const cases = [
    { alpha: "deactivate", resize: true, expected: "35649380e2d3c3c0" },
    { alpha: "disassociate", resize: true, expected: "88ffff00ffffff00" },
    { alpha: "on", resize: true, expected: "35649350e2d3c3b0" },
    { alpha: "discrete", resize: true, expected: "35649350e2d3c3b0" },
    { alpha: "associate", resize: true, expected: "0c213680a09285c0" },
    { alpha: "deactivate", resize: false, expected: "123456408badcf80fedcbac0" },
    { alpha: "disassociate", resize: false, expected: "48cfff40ffffff80fffff7c0" },
];

    it.each(cases)(`sync: thumbnail with $alpha alpha, resampling=$resize`, async ({ alpha, resize, expected }) => {
        const argv = ["xc:#12345640", "xc:#8badcf80", "xc:#fedcbac0", "+append", "-alpha", alpha,
            ...(resize ? ["-thumbnail", "2x1!"] : []), "-alpha", "activate",
            "-depth", "8", `rgba:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
