import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit channel output.
const cases = [
    { alpha: "Disassociate", factor: 2, channel: "A", expected: "00000000" },
    { alpha: "Disassociate", factor: 3, channel: "A", expected: "000000000000000000" },
    { alpha: "Disassociate", factor: 1, channel: "A", expected: "60" },
    { alpha: "Discrete", factor: 2, channel: "A", expected: "60606060" },
    { alpha: "Discrete", factor: 3, channel: "A", expected: "606060606060606060" },
    { alpha: "On", factor: 2, channel: "A", expected: "60606060" },
    { alpha: "Disassociate", factor: 2, channel: "R", expected: "ffffffff" },
];

    it.each(cases)(`sync: magnify $factor x with $alpha alpha, channel $channel`, async ({ alpha, factor, channel, expected }) => {
        const argv = ["xc:#80402060", "-alpha", alpha,
            ...(factor === 3 ? ["-define", "magnify:method=scale3x"] : []),
            ...(factor > 1 ? ["-magnify"] : []), "-channel", channel, "-separate", "+channel",
            "-depth", "8", `gray:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
