import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: separated planes do not retain input alpha metadata.

    it.each([
        { alpha: "Deactivate", channel: "R", planes: 1 },
        { alpha: "Deactivate", channel: "All", planes: 3 },
        { alpha: "Discrete", channel: "R", planes: 1 },
        { alpha: "Off", channel: "R", planes: 1 },
        { alpha: "On", channel: "R", planes: 1 },
        { alpha: "Copy", channel: "All", planes: 4 }
    ])(`sync: separates $channel after -alpha $alpha into Gray planes without alpha`, async ({ alpha, channel, planes }) => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const argv = ["xc:#80402860", "-alpha", alpha, "-channel", channel, "-separate", "+channel",
            "-format", "%[colorspace]|%[channels];", "info:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe("Gray|gray  1.0;".repeat(planes));
    });
