import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { name: "single row", input: ["xc:red", "xc:blue", "xc:red", "+append"], output: "1x2+1+0|1,0 2,2|3x1", warning: false },
        { name: "single column", input: ["xc:red", "xc:blue", "xc:red", "-append"], output: "2x1+0+1|0,1 2,2|1x3", warning: false },
        { name: "solid row", input: ["-size", "3x1", "xc:red"], format: "%@", output: "0x1+3+1", warning: true },
        { name: "solid column", input: ["-size", "1x3", "xc:red"], format: "%@", output: "1x0+1+3", warning: true },
        { name: "solid row bounding box", input: ["-size", "3x1", "xc:red"], format: "%[bounding-box]", output: "3,1 3,2", warning: true },
        { name: "solid column bounding box", input: ["-size", "1x3", "xc:red"], format: "%[bounding-box]", output: "1,3 2,3", warning: true },
        { name: "single pixel", input: ["xc:red"], output: "1x1+1+1|1,1 2,2|1x1", warning: false },
        { name: "two-dimensional control", input: ["-size", "3x3", "xc:white", "-fill", "red", "-draw", "point 1,1"], output: "1x1+1+1|1,1 2,2|3x3", warning: false },
        { name: "cropped row", input: ["xc:red", "xc:blue", "xc:red", "+append", "-trim"], output: "1x1+1+1|1,1 2,2|1x1", warning: false },
        { name: "cropped column", input: ["xc:red", "xc:blue", "xc:red", "-append", "-trim"], output: "1x1+1+1|1,1 2,2|1x1", warning: false }
    ])(`sync formats native bounds for $name`, async ({ input, output, warning, format = "%@|%[bounding-box]|%wx%h" }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = [...input, "-format", format, "info:/out"];

        const result = runMagickCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: warning ? "magick: geometry does not contain image\n" : "" });
        const written = files.get("/out");
        expect(new TextDecoder().decode(written)).toBe(output);
    });
