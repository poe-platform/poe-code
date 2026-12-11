import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference pixels, RGBA16 big-endian.

    it.each([
        { alpha: ["Associate"], source: 1, expected: "74664f202f65b7f7" },
        { alpha: ["Associate"], source: 0, expected: "8ad1552428aeffff" },
        { alpha: ["Disassociate"], source: 1, expected: "ada770063c5eb7f7" },
        { alpha: ["Disassociate"], source: 0, expected: "956c71bc51baffff" },
        { alpha: ["Associate", "Deactivate"], source: 1, expected: "74664f202f651c1c" },
        { alpha: ["Disassociate", "Deactivate"], source: 1, expected: "ada770063c5e1c1c" },
        { alpha: [], source: -1, expected: "8e0e5dde3535b7f7" },
    ])(`sync: poly with $alpha on source $source`, async ({ alpha, source, expected }) => {
        const argv = ["xc:#173e5970", "xc:#b56829cf"].flatMap((input, index) =>
            index === source ? ["(", input, ...alpha.flatMap(value => ["-alpha", value]), ")"] : [input]);
        argv.push("-poly", "0.25,1,0.75,1", "-depth", "16", "-endian", "MSB", "rgba:-");

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
