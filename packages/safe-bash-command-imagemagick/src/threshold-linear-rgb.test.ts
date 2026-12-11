import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: threshold relabels linear samples as sRGB.

    it.each([
        { space: "RGB", operation: ["-threshold", "20%"], pixels: "000000ff", metadata: "sRGB" },
        { space: "scRGB", operation: ["-threshold", "20%"], pixels: "000000ff", metadata: "sRGB" },
        { space: "sRGB", operation: ["-threshold", "20%"], pixels: "ffffffff", metadata: "sRGB" },
        { space: "RGB", operation: ["-intensity", "Rec709Luminance", "-threshold", "2%"], pixels: "000000ff", metadata: "sRGB" },
        { space: "RGB", operation: ["-intensity", "Average", "-threshold", "2%"], pixels: "ffffffff", metadata: "sRGB" },
        { space: "RGB", operation: ["-channel", "R", "-threshold", "2%"], pixels: "ff1019ff", metadata: "sRGB" },
        { space: "RGB", operation: ["-auto-threshold", "Otsu"], pixels: "000000ff000000ff000000ff", metadata: "sRGB 26.2745%" },
        { space: "sRGB", operation: ["-auto-threshold", "Otsu"], pixels: "ffffffffffffffffffffffff", metadata: "sRGB 26.2745%" },
        { space: "RGB", operation: ["-auto-threshold", "Triangle"], pixels: "ffffffffffffffffffffffff", metadata: "sRGB 0%" },
    ])(`sync: $space $operation uses native samples`, async ({ space, operation, pixels, metadata }) => {
        const automatic = operation[0] === "-auto-threshold";
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#344658", ...(automatic ? ["xc:#344859", "xc:#34475a", "+append"] : []),
            "-colorspace", space, ...operation,
            "-format", `%[colorspace]${automatic ? " %[auto-threshold:threshold]" : ""}`, "-write", "info:/metadata",
            "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        let stderr = "";
        const result = runConvertCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out")!;
        const info = files.get("/metadata")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixels);
        expect(new TextDecoder().decode(info)).toBe(metadata);
    });
