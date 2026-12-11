import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI counts the current image list, not each source file.

    it.each([
        { images: ["xc:red"], operations: ["-thumbnail", "2x2"], expected: "1|" },
        { images: ["xc:red", "xc:blue"], operations: ["-thumbnail", "2x2"], expected: "2|2|" },
        { images: ["xc:red", "xc:blue"], operations: ["-thumbnail", "2x2", "-thumbnail", "1x1"], expected: "2|2|" },
        { images: ["xc:red", "xc:blue"], operations: ["-thumbnail", "5x3"], expected: "2|2|" },
        { images: ["xc:red", "xc:blue"], operations: ["-delete", "0", "-thumbnail", "2x2"], expected: "1|" },
        { images: ["xc:red", "xc:blue"], operations: ["-thumbnail", "2x2", "-delete", "0", "-thumbnail", "1x1"], expected: "1|" },
        { images: ["xc:red"], operations: ["-duplicate", "2", "-thumbnail", "2x2"], expected: "3|3|3|" },
    ])(`sync counts thumbnail pages for $images $operations`, async ({ images, operations, expected }) => {
        const args = ["-size", "5x3", ...images, ...operations, "-format", "%[Thumb::Document::Pages]|", "info:-"];

        let stdout = "", stderr = "";

        const result = runMagickCliSync(args, new Map());
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toBe(expected);
    });
