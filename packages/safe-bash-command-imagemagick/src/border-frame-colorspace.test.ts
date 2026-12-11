import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: decoration colors are samples in the working colorspace.

    for (const operation of ["-border", "-frame"]) {
        it.each([
            { colorspace: "HSL", padding: "162a2aff" },
            { colorspace: "Lab", padding: "00f1ffff" },
            { colorspace: "sRGB", padding: "805020ff" },
        ].flatMap(test => [{ ...test, width: 1, height: 1 }, { ...test, width: 1025, height: 2 }]))(`sync: ${operation} positions $colorspace samples inside $width x $height padding`, async ({ colorspace, padding, width, height }) => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", `${width}x${height}`, "xc:#203050", "-colorspace", colorspace, "-bordercolor", "#805020", "-mattecolor", "#805020",
                operation, "1x1", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(args, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(padding.repeat(width + 2) + (padding + "203050ff".repeat(width) + padding).repeat(height) + padding.repeat(width + 2));
        });
    }
    it(`sync: preserves an unframed HSL round trip`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#203050", "-colorspace", "HSL", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe("203050ff");
    });
