import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const ppm = Buffer.from("UDYKNCAxCjI1NQrwCiE0zFMgU+r7zSA=", "base64");

    // ImageMagick 7.1.2-35 Q16-HDRI converts CMYK to sRGB when cycling.
    it.each([
        { operations: ["-cycle", "1", "-depth", "8", "rgba:/out"], expected: "34cc53fffbcd20fff00a21ff2053eaff", encoding: "hex" },
        { operations: ["-cycle", "1", "-format", "%r;%[channels];%k", "info:/out"], expected: "PseudoClass sRGB ;srgb  4.0;4", encoding: "utf8" },
        { operations: ["-format", "%r;%[channels];%k", "info:/out"], expected: "DirectClass CMYK ;cmyk  4.0;4", encoding: "utf8" },
        { operations: ["-depth", "8", "rgba:/out"], expected: "f00a21ff34cc53ff2053eafffbcd20ff", encoding: "hex" }
    ] as const)(`sync matches native CMYK output for $operations`, async ({ operations, expected, encoding }) => {
        const files = new Map<string, Uint8Array>([["/a.ppm", ppm], ["/out", Buffer.from("KEEP")]]);

        const args = ["/a.ppm", "-colorspace", "CMYK", ...operations];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        const output = files.get("/out")!;
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        expect(Buffer.from(output).toString(encoding)).toBe(expected);
    });
