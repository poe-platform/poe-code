import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7 Q16-HDRI RGB8 results, including untouched gray pixels.

    for (const selection of ["region", "mask", "none"] as const) {
        it.each(["R", "G", "B", "RGB"])(`sync: grayscale clamp with ${selection} and channel %s`, async channel => {

            const files = new Map<string, Uint8Array>();
            const argv = [
                ...(selection === "mask" ? ["(", "xc:white", "xc:black", "xc:white", "+append", "-write", "mpr:mask", "+delete", ")"] : []),
                "xc:#465689", "xc:#796589", "xc:#cabfad", "+append", "-colorspace", "Gray", "-channel", channel,
                "-evaluate", "multiply", "4",
                ...(selection === "region" ? ["-region", "1x1+1+0"] : selection === "mask" ? ["-write-mask", "mpr:mask"] : []),
                "-clamp",
                ...(selection === "region" ? ["+region"] : selection === "mask" ? ["+write-mask"] : []),
                "-evaluate", "divide", "4", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out",
            ];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            const expected = channel === "G" || channel === "B" ? "5656566c6c6cc0c0c0"
                : selection === "none" ? "404040404040404040" : "565656404040c0c0c0";
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
