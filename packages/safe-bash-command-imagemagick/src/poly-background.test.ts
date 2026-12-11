import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes.

    for (const output of ["rgba:-", "PNG32:-"]) {
        it.each([
            { name: "grouped background", grouped: true, background: true, size: "1x1", expected: "12345680a9bc8370" },
            { name: "ungrouped background", grouped: false, background: true, size: "1x1", expected: "12345680a9bc8370" },
            { name: "default background", grouped: true, background: false, size: "1x1", expected: "12345680ffffffff" },
            { name: "equal sizes", grouped: true, background: true, size: "2x1", expected: "1234568012345680" },
        ])(`sync ${output}: preserves $name for polynomial padding`, async ({ grouped, background, size, expected }) => {

            const args = [
                ...(grouped ? ["-respect-parentheses", "("] : []),
                "-size", "2x1", "xc:#27548380",
                ...(grouped ? [")", "("] : []),
                "-size", size, "xc:#12345680",
                ...(background ? ["-background", "#a9bc8370"] : []),
                "-virtual-pixel", "Background",
                ...(grouped ? [")"] : []),
                "-poly", "0,1,1,1", "-colorspace", "sRGB", "-depth", "8", output,
            ];
            const result = runMagickCliSync(args, new Map());
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
            expect(Buffer.from(output === "PNG32:-" ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
        });
    }
