import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: translucent source and fill; raw RGBA output.
const cases = [
    ["HSL", false, [0x40, 0x80, 0xa0, 0x80]],
    ["HSL", true, [0x24, 0x31, 0x37, 0x80]],
    ["Lab", false, [0x40, 0x80, 0xa0, 0x80]],
    ["Lab", true, [0x00, 0xf6, 0xff, 0x80]],
    ["sRGB", true, [0x40, 0x47, 0x61, 0x80]],
] as const;

    it.each(cases)(`sync: preserves %s tint=%s through conversion to sRGB`, async (space, tint, expected) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#4080a080", "-colorspace", space,
            ...(tint ? ["-fill", "#bf605040", "-tint", "60%"] : []),
            "-colorspace", "sRGB", "-depth", "8", "rgba:/out.rgba"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.rgba")!;
        expect([...output]).toEqual(expected);
    });
