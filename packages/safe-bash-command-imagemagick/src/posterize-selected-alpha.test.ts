import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 output.

    for (const method of ["FloydSteinberg", "Riemersma"]) {
        it.each([
            { color: "#9050c080", channels: ["-channel", "G"], dither: ["-dither", method], expected: "00000000" },
            { color: "#9050c0ff", channels: ["-channel", "G"], dither: ["-dither", method], expected: "00000000" },
            { color: "#9050c080", channels: ["-channel", "RGB"], dither: ["-dither", method], expected: "00000000" },
            { color: "#9050c080", channels: [], dither: ["-dither", method], expected: "80008080" },
            { color: "#9050c0", channels: ["-channel", "G"], dither: ["-dither", method], expected: "008000ff" },
            { color: "#9050c080", channels: ["-channel", "G"], dither: ["+dither"], expected: "9080c080" }
        ])(`sync: posterizes $color $channels $dither with palette alpha`, async ({ color, channels, dither, expected }) => {

            const files = new Map<string, Uint8Array>();
            const argv = ["-seed", "42", `xc:${color}`, ...channels, ...dither, "-posterize", "3", "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
