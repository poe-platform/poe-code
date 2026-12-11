import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const translucent of [true, false]) {
        it.each([
            { space: "sRGB", channels: "srgb", count: 3 },
            { space: "CMYK", channels: "cmyk", count: 4 },
            { space: "Lab", channels: "cielab", count: 3 },
            { space: "DisplayP3", channels: "displayp3", count: 3 },
            { space: "RGB", channels: "rgb", count: 3 }
        ])(`sync: missed floodfill in $space activates alpha only for translucent fill (${translucent})`, async ({ space, channels, count }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#34a05c", "-colorspace", space, "-fill", translucent ? "#cf468380" : "#cf4683",
                "-floodfill", "+0+0", "black", "-format", "%[channels]", "-write", "info:channels",
                "-channel", "A", "-evaluate", "set", "25%", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            const output = files.get("out")!;
            const metadata = files.get("channels")!;
            expect(new TextDecoder().decode(metadata)).toBe(`${channels}${translucent ? "a " : "  "}${count + Number(translucent)}.0`);
            expect([...output]).toEqual([0x34, 0xa0, 0x5c, translucent ? 0x40 : 0xff]);
        });
    }
