import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: C,M,Y,K,A bytes, or R,G,B,A after sRGB conversion.

    it.each([
        ["K", "0", false, "9933005f80"],
        ["K", "50", false, "9933003080"],
        ["K", "0,0,0,100", false, "9933000080"],
        ["K", "0,0,0,100", true, "66ccff80"],
        ["A", "50", false, "9933005f80"],
    ] as const)(`sync: colorize channel %s by %s (sRGB=%s)`, async (channel, strength, rgb, expected) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#4080a080", "-colorspace", "CMYK", "-channel", channel,
            "-fill", "#bf605040", "-colorize", strength, "+channel",
            ...(rgb ? ["-colorspace", "sRGB"] : []), "-depth", "8",
            `${rgb ? "rgba" : "cmyka"}:${"/out"}`];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
