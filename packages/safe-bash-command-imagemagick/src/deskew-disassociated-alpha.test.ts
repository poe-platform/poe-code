import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: deskew discards disassociated
// alpha, while deactivated alpha retains its samples on the new canvas.

    it.each([
        { alpha: "disassociate", channels: true, expected: "srgb  3.0" },
        { alpha: "disassociate", channels: false, expected: "000000000000000000" },
        { alpha: "deactivate", channels: false, expected: "ffffffff40ffffffff" }
    ])(`sync: deskew after $alpha (channels=$channels)`, async ({ alpha, channels, expected }) => {
        const argv = ["xc:#12345640", "-alpha", alpha, "-filter", "point", "-deskew", "40%",
            ...(channels ? ["-format", "%[channels]"]
                : ["-alpha", "activate", "-channel", "A", "-separate", "+channel", "-depth", "8"]),
            `${channels ? "info" : "gray"}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from(files.get("/out")!).toString(channels ? "utf8" : "hex");
        expect(output).toBe(expected);
    });
