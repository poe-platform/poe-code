import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI outputs, with explicit little-endian 16-bit encoding.
const cases = [
    { name: "metadata", args: ["-colorspace", "LinearGray", "-format", "%[colorspace]", "info:out"], hex: "4c696e65617247726179" },
    { name: "16-bit channel", args: ["-colorspace", "LinearGray", "-channel", "R", "-separate", "+channel", "-depth", "16", "-endian", "LSB", "gray:out"], hex: "191d" },
    { name: "sRGB conversion", args: ["-colorspace", "LinearGray", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5f5f5f60" },
    { name: "solarize", args: ["-colorspace", "LinearGray", "-channel", "RGB", "-solarize", "40%", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "1d1d1d60" },
    { name: "linear RGB input", args: ["-colorspace", "RGB", "-colorspace", "LinearGray", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5f5f5f60" },
    { name: "repeated conversion", args: ["-colorspace", "LinearGray", "-colorspace", "lineargray", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5f5f5f60" },
    { name: "nonlinear Gray input", args: ["-colorspace", "Gray", "-colorspace", "LinearGray", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5b5b5b60" },
    { name: "luminance control", args: ["-grayscale", "Rec709Luminance", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5f5f5f60" },
    { name: "Gray control", args: ["-colorspace", "Gray", "-channel", "RGB", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:out"], hex: "5b5b5b60" },
];

    it.each(cases)(`sync: LinearGray $name matches native output`, async ({ args, hex }) => {
        const argv = ["xc:#80562360", ...args];
        const files = new Map<string, Uint8Array>([["out", Buffer.from("KEEP")]]);

        let stderr = "";

        const result = runMagickCliSync(argv, files);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });

// Native ImageMagick Q16-HDRI: magick 'xc:#3685c3' -colorspace LinearGray -depth 8 txt:-
const linearGrayTxt = "# ImageMagick pixel enumeration: 1,1,0,255,lineargray\n0,0: (55)  #373737  lineargray(55)\n";

    it.each([
        { input: ["xc:#3685c3", "-colorspace", "LinearGray"], expected: "LinearGray/lineargray(21.4979%)" },
        { input: ["xc:#3685c380", "-colorspace", "LinearGray"], expected: "LinearGray/lineargraya(21.4979%,0.501961)" },
        { input: ["xc:#3685c3", "-colorspace", "Gray"], expected: "Gray/gray(47.3238%)" },
        { input: ["xc:#3685c380", "-colorspace", "Gray"], expected: "Gray/graya(47.3238%,0.501961)" },
        { input: ["in.txt"], expected: "LinearGray/lineargray(55)" },
    ])(`sync: formats $expected`, async ({ input, expected }) => {
        const argv = [...input, "-format", "%[colorspace]/%[pixel:p{0,0}]", "info:"];
        const files = new Map([["in.txt", new TextEncoder().encode(linearGrayTxt)]]);

        let stdout = "", stderr = "";

        const result = runMagickCliSync(argv, files);
        stdout = String(result.stdout);
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
