import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA after reactivating stored alpha.
const cases = [
    { alpha: "discrete", channel: "A", shade: true, expected: "203040b4" },
    { alpha: "discrete", channel: "A", shade: false, expected: "20304060" },
    { alpha: "discrete", channel: "R", shade: true, expected: "b4304060" },
    { alpha: "on", channel: "A", shade: true, expected: "203040b4" },
    { alpha: "deactivate", channel: "A", shade: true, expected: "20304060" },
];

    it.each(cases)(`sync: alpha $alpha, channel $channel, shade=$shade`, async ({ alpha, channel, shade, expected }) => {
        const argv = ["xc:#20304060", "-alpha", alpha, "-channel", channel,
            ...(shade ? ["-shade", "0x45"] : []), "+channel", "-alpha", "activate", "-depth", "8",
            `rgba:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
