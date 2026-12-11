import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a later multiply exposes retained sub-byte RGB.

    it.each([
        { add: "0.25", paint: ["-fill", "blue", "-opaque", "white"], expected: "09c400000000" },
        { add: "0.25", paint: ["-transparent", "white"], expected: "09c400000000" },
        { add: "0.25", paint: [], expected: "09c400000000" },
        { add: "1", paint: ["-fill", "blue", "-opaque", "white"], expected: "271000000000" },
    ])(`sync: preserves working samples after add $add and $paint`, async ({ add, paint, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:black", "-channel", "R", "-evaluate", "add", add, "+channel", ...paint,
            "-channel", "R", "-evaluate", "multiply", "10000", "+channel", "-depth", "16", "-endian", "MSB", "rgb:-"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
    });
