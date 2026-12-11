import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, full RGB bytes and dimensions/color counts.

    it.each([
        { options: ["+segment"], position: 7 },
        { options: ["(", "+segment", ")"], position: 8 },
        { options: ["-segment", "1x1"], position: 0 },
    ])(`sync: matches native segment status for $options`, async ({ options, position }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "32x32", "xc:red", "xc:lime", "xc:blue", "+append", ...options, "-format", "COLORS=%k", "info:"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(position ? 1 : 0);
        expect.soft(result.stderr).toBe(position
            ? `magick: option deprecated, unable to execute '+segment' at CLI arg ${position}\n` : "");
        expect(result.stdout).toBe(position ? "" : "COLORS=3");
    });
    it.each<{ input: string[]; segmented: boolean; pixels: string; info: string; coder?: string; after?: string[] }>([
        { input: ["xc:red", "xc:blue", "+append"], segmented: true, pixels: "ff0000ff0000", info: "2x1 1" },
        { input: ["xc:red", "xc:blue", "+append"], segmented: false, pixels: "ff00000000ff", info: "2x1 2" },
        { input: ["-size", "12x1", "gradient:red-blue"], segmented: true, pixels: "ff0000".repeat(12), info: "12x1 1" },
        { input: ["-size", "12x1", "gradient:red-blue"], segmented: false, pixels: "ff0000e80017d1002eb90046a2005d8b007474008b5d00a24600b92e00d11700e80000ff", info: "12x1 12" },
        { input: ["xc:rgba(255,0,0,0.5)", "xc:blue", "+append"], segmented: true, pixels: "ff0000ffff0000ff", info: "2x1 1", coder: "rgba" },
        { input: ["xc:red", "xc:blue", "+append", "-colors", "2"], segmented: true, pixels: "ff0000ff0000", info: "2x1 1" },
        { input: ["xc:blue", "xc:red", "+append"], segmented: true, pixels: "ff0000ff0000", info: "2x1 1" },
        { input: ["xc:red", "xc:lime", "xc:blue", "+append"], segmented: true, pixels: "555555".repeat(3), info: "3x1 1" },
        { input: ["-size", "8x8", "xc:red", "xc:blue", "+append"], segmented: true, pixels: "800080".repeat(128), info: "16x8 1" },
        { input: ["xc:#4080c0"], segmented: true, pixels: "000000", info: "1x1 1" },
        { input: ["-size", "32x32", "xc:red", "xc:lime", "xc:blue", "+append"], segmented: true, pixels: ("ff0000".repeat(32) + "00ff00".repeat(32) + "0000ff".repeat(32)).repeat(32), info: "96x32 3" },
        ...["Lab", "HSL", "XYZ", "CMYK"].flatMap((colorspace, index) => [false, true].map(segmented => ({
            input: ["-size", "32x32", "xc:red", "xc:lime", "xc:blue", "+append", "-colorspace", colorspace],
            segmented,
            after: ["-colorspace", "sRGB"],
            pixels: segmented ? ["00ff03", "01ff01", "000000", "555555"][index]!.repeat(3072)
                : ("ff0000".repeat(32) + "00ff00".repeat(32) + "0000ff".repeat(32)).repeat(32),
            info: `96x32 ${segmented ? 1 : 3}`,
        }))),
    ])(`sync: $input segmented=$segmented`, async ({ input, segmented, pixels, info, coder, after }) => {

        const files = new Map<string, Uint8Array>();
        const argv = [...input, ...(segmented ? ["-segment", "1x1"] : []), ...(after ?? []), "-depth", "8", "-write", `${coder ?? "rgb"}:/pixels`, "-format", "%wx%h %k", "info:/info"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/pixels")!;
        const metadata = files.get("/info")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixels);
        expect(new TextDecoder().decode(metadata)).toBe(info);
    });
