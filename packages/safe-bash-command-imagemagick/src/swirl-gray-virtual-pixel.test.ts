import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: big-endian RGBA16 at pixel (1, 4).

    it.each([
        { background: "black", virtualPixel: "gray", angle: "-210", expected: "2a802a802a80ffff" },
        { background: "#800080008000", virtualPixel: "background", angle: "-210", expected: "2a802a802a80ffff" },
        { background: "#808080", virtualPixel: "background", angle: "-210", expected: "2aab2aab2aabffff" },
        { background: "black", virtualPixel: "gray", angle: "0", expected: "000000000000ffff" },
        { background: "black", virtualPixel: "black", angle: "-210", expected: "000000000000ffff" },
        { background: "black", virtualPixel: "white", angle: "-210", expected: "550055005500ffff" },
    ])(`sync: swirls $angle with $virtualPixel virtual pixels and $background background`, async ({ background, virtualPixel, angle, expected }) => {
        const args = ["-size", "2x5", "xc:black", "-background", background, "-virtual-pixel", virtualPixel,
            "-interpolate", "bilinear", "-swirl", angle, "-crop", "1x1+1+4", "+repage", "-depth", "16", "-endian", "MSB", "rgba:-"];

        const files = new Map<string, Uint8Array>();
        let output: Uint8Array;
        {
            const result = runMagickCliSync(args, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            output = result.stdoutBytes ?? Buffer.from(result.stdout);
        }
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
