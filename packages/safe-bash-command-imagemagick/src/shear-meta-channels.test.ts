import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: nonconstant Meta0 from a black-white gradient.

    for (const dimensions of [false, true]) it.each([
        { shear: "0x0", size: "3x2", hex: "000000ffffff" },
        { shear: "25x0", size: "4x2", hex: "00".repeat(8) },
        { shear: "0x25", size: "3x3", hex: "00".repeat(9) },
    ])(`sync: extracts Meta0 after $shear (dimensions=${dimensions})`, async ({ shear, size, hex }) => {
        const args = ["-size", "3x2", "xc:black", "-duplicate", "3", "gradient:black-white", "-combine", "-shear", shear,
            "-channel", "Meta0", "-separate", "+channel", ...(dimensions ? ["-format", "%wx%h", "info:-"] : ["-depth", "8", "gray:-"])];
        const files = new Map<string, Uint8Array>();

        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes
            : typeof result.stdout === "string" ? Buffer.from(result.stdout) : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString(dimensions ? "utf8" : "hex")).toBe(dimensions ? size : hex);
    });
