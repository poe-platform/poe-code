import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { operation: "-thumbnail", size: "1x1", property: undefined, expected: "https://imagemagick.org" },
        { operation: "-thumbnail", size: "1x1", property: "software", expected: "https://imagemagick.org" },
        { operation: "-thumbnail", size: "2x2", property: "Software", expected: "https://imagemagick.org" },
        { operation: "-thumbnail", size: "2x2", property: "sOfTwArE", expected: "https://imagemagick.org" },
        { operation: "-resize", size: "1x1", property: "software", expected: "original" },
        { operation: "-resize", size: "2x2", property: "Software", expected: "original" }
    ])(`sync: $operation sets Software correctly (size=$size, property=$property)`, async ({ operation, size, property, expected }) => {
        const args = ["-size", size, "xc:blue", ...(property ? ["-set", property, "original"] : []),
            operation, "1x1", "-format", "%[software]|%[Software]", "info:"];

        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, new Map());
            expect(result.exitCode, result.stderr).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stdout).toBe(`${expected}|${expected}`);
        expect(stderr).toBe("");
    });
