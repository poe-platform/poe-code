import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: nonconstant Meta0 from a black-white gradient.

    for (const dimensions of [false, true]) it.each([
        { rotation: [], size: "3x2", hex: "000000ffffff" },
        { rotation: ["-rotate", "90"], size: "2x3", hex: "ff00ff00ff00" },
        { rotation: ["-rotate", "37"], size: "5x6", hex: "00".repeat(30) },
    ])(`sync: extracts Meta0 after $rotation (dimensions=${dimensions})`, async ({ rotation, size, hex }) => {
        const args = ["-size", "3x2", "xc:black", "-duplicate", "3", "gradient:black-white", "-combine", ...rotation,
            "-channel", "Meta0", "-separate", "+channel", ...(dimensions ? ["-format", "%wx%h", "info:-"] : ["-depth", "8", "gray:-"])];
        const files = new Map<string, Uint8Array>();

        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : typeof result.stdout === "string" ? Buffer.from(result.stdout) : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString(dimensions ? "utf8" : "hex")).toBe(dimensions ? size : hex);
    });
