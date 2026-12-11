import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: R selects Gray's single color sample; G/B are absent.
// Convert back to sRGB so the raw output exposes inconsistent backing samples.

    for (const operator of [["-equalize"], ["-normalize"], ["-contrast-stretch", "0x0"]]) {
        const equalize = operator[0] === "-equalize";
        it.each([
            { space: "Gray", channel: "R", expected: equalize ? "555555aaaaaaffffff" : "000000808080ffffff" },
            { space: "Gray", channel: "G", expected: "404040808080c0c0c0" },
            { space: "Gray", channel: "B", expected: "404040808080c0c0c0" },
            { space: "Gray", channel: "RGB", expected: equalize ? "555555aaaaaaffffff" : "000000808080ffffff" },
            { space: "Gray", channel: "", expected: equalize ? "555555aaaaaaffffff" : "000000808080ffffff" },
            { space: "sRGB", channel: "R", expected: equalize ? "554040aa8080ffc0c0" : "004040808080ffc0c0" },
        ])(`sync: ${operator.join(" ")} respects $space channel $channel`, async ({ space, channel, expected }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append", "-colorspace", space,
                ...(space === "sRGB" ? ["-type", "TrueColor"] : []),
                ...(channel ? ["-channel", channel] : []), ...operator,
                "+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
