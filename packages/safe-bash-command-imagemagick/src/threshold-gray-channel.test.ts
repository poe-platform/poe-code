import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray has one color sample, selected by R.
// Converting back to sRGB exposes the physical samples, not just the Gray tag.

    for (const operator of [["-threshold", "20%"], ["-auto-threshold", "Otsu"]]) {
        it.each([
            { channel: "R", expected: "ffffff80" },
            { channel: "G", expected: "43434380" },
            { channel: "B", expected: "43434380" },
            { channel: "A", expected: "434343ff" },
            { channel: "RGB", expected: "ffffff80" },
            { channel: "RGBA", expected: "ffffffff" },
            { channel: "", expected: "ffffffff" },
        ])(`sync: ${operator.join(" ")} preserves Gray samples for $channel`, async ({ channel, expected }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#34465880", "-colorspace", "Gray",
                ...(channel ? ["-channel", channel] : []), ...operator,
                "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
