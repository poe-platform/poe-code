import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const target of ["info:/out", "info:-"]) {
        it.each([
            { options: ["-regard-warnings"], format: "%@", draw: false, output: "0x0+6+5", exitCode: 1 },
            { options: ["-regard-warnings"], format: "%[bounding-box]", draw: false, output: "6,5 6,5", exitCode: 1 },
            { options: [], format: "%@", draw: false, output: "0x0+6+5", exitCode: 0 },
            { options: [], format: "%[bounding-box]", draw: false, output: "6,5 6,5", exitCode: 0 },
            { options: ["-regard-warnings", "+regard-warnings"], format: "%@", draw: false, output: "0x0+6+5", exitCode: 0 },
            { options: ["-regard-warnings", "+regard-warnings"], format: "%[bounding-box]", draw: false, output: "6,5 6,5", exitCode: 0 },
            { options: ["-regard-warnings"], format: "%@|%[bounding-box];", draw: true, output: "2x2+2+1|2,1 4,3;", exitCode: 0 },
            ...[
                { format: "%@|%[bounding-box]", output: "0x0+6+5|6,5 6,5" },
                { format: "%[bounding-box]|%@", output: "6,5 6,5|0x0+6+5" },
                { format: "%@|%@", output: "0x0+6+5|0x0+6+5" },
                { format: "%[bounding-box]|%[bounding-box]", output: "6,5 6,5|6,5 6,5" }
            ].flatMap(test => [[], ["-quiet"], ["-regard-warnings"], ["-quiet", "-regard-warnings"]].map(options => ({
                ...test, options, draw: false, exitCode: options.includes("-regard-warnings") ? 1 : 0
            })))
        ])(`sync ${target}: $options $format (draw=$draw)`, async ({ options, format, draw, output, exitCode }) => {
            const keep = new TextEncoder().encode("KEEP"), files = new Map([["/out", keep]]);

            const args = [...options, "-size", "6x5", "xc:white", ...(draw ? ["-fill", "red", "-draw", "rectangle 2,1 3,2"] : []), "-format", format, target];

            const result = runMagickCliSync(args, files);
            expect(result).toEqual({ exitCode, stdout: target === "info:-" ? output : "", stderr: draw || options.includes("-quiet") ? "" : "magick: geometry does not contain image\n" });
            const written = files.get("/out");
            expect(new TextDecoder().decode(written)).toBe(target === "info:-" ? "KEEP" : output);
        });
    }
