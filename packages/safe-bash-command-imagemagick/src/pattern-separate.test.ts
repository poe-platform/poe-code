import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: natural PBM tiles are gray, while
// the GIF checkerboard and explicitly sized canvases have RGB channels.

    it.each([
        { input: ["pattern:horizontal"], expected: "1:8x4;" },
        { input: ["pattern:checkerboard"], expected: "3:30x30;3:30x30;3:30x30;" },
        { input: ["-size", "4x3", "pattern:horizontal"], expected: "3:4x3;3:4x3;3:4x3;" },
        { input: ["-size", "4x3", "pattern:horizontal", "-channel", "R"], expected: "1:4x3;" },
    ])(`sync: separates native pattern channels for $input`, async ({ input, expected }) => {
        const argv = [...input, "-separate", "-format", "%n:%wx%h;", "info:"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
