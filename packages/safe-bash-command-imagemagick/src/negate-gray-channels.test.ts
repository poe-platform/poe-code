import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Gray and LinearGray have only one color channel.
const cases = [
    ...["Gray", "LinearGray"].flatMap(space => [
        { space, channel: "R", expected: space === "Gray" ? "99999980" : "efefef80" },
        { space, channel: "G", expected: "66666680" },
        { space, channel: "B", expected: "66666680" },
        { space, channel: "A", expected: "6666667f" },
        { space, channel: "RGB", expected: space === "Gray" ? "99999980" : "efefef80" },
    ]),
    { space: "sRGB", channel: "R", expected: "99666680" },
    { space: "sRGB", channel: "G", expected: "66996680" },
    { space: "sRGB", channel: "B", expected: "66669980" },
];

    for (const operation of ["-negate", "+negate"]) {
        it.each(cases)(`sync: ${operation} selects $channel in $space`, async ({ space, channel, expected }) => {
            const files = new Map<string, Uint8Array>();

            const args = ["xc:#66666680", "-colorspace", space, "-channel", channel, operation,
                "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];
            const stderr = "";
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, stderr).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
