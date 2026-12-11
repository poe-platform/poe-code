import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, including the unchanged-plane controls.

    it.each([
        ["HSL", "R", "Associate", 0x04],
        ["HSL", "R", "Disassociate", 0x1f],
        ["Lab", "R", "Associate", 0x21],
        ["Lab", "R", "Disassociate", 0xec],
        ["CMYK", "K", "Associate", 0x30],
        ["CMYK", "K", "Disassociate", 0xff],
        ["HSL", "R", "", 0x0c],
        ["Lab", "R", "", 0x59],
        ["CMYK", "K", "", 0x7f],
        ["sRGB", "R", "Associate", 0x30],
    ] as const)(`sync: %s %s alpha %s`, async (space, channel, mode, expected) => {
        const argv = ["xc:#80402860", "-colorspace", space, ...(mode ? ["-alpha", mode] : []),
            "-channel", channel, "-separate", "+channel", "+append", "-depth", "8", "gray:out"];
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["out", keep]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect([...(files.get("out")!)]).toEqual([expected]);
    });
