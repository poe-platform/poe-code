import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { options: ["-colorspace", "CMYK"], expected: "bf80007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "b=>b"], expected: "bf80007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "r=>g"], expected: "bfbf007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "r<=>g"], expected: "80bf007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "r=>a"], expected: "bf80007fbf" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "a=>g"], expected: "bfc0007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "g=25%"], expected: "bf40007fc0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "r=>g", "-colorspace", "sRGB"], format: "rgba", expected: "202080c0" },
        { options: ["-colorspace", "CMYK", "(", "xc:#80402080", "-colorspace", "CMYK", ")", "-channel-fx", "|b=>g"], expected: "bfbf007fc0" },
        { options: ["-channel-fx", "b=>b"], format: "rgba", expected: "204080c0" },
        { options: ["-colorspace", "CMYK", "-channel-fx", "r=>r", "-format", "%[colorspace]|%[channels]|%[type]"], format: "info", expected: "CMYK|cmyka 5.0|ColorSeparationAlpha" },
    ])(`preserves CMYK inks and alpha in sync: $options`, async ({ options, format = "cmyka", expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference outputs.

        const argv = ["xc:#204080c0", ...options, "-depth", "8", `${format}:-`];

        let output: Buffer;
        {
            const result = runMagickCliSync(argv, new Map());
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            output = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(output.toString(format === "info" ? "utf8" : "hex")).toBe(expected);
    });

    it(`preserves 16-bit CMYK assignments across storage chunks in sync`, async () => {
        const argv = ["-size", "513x1", "xc:#204080c0", "-colorspace", "CMYK", "-channel-fx", "r=>g", "-depth", "16", "-endian", "MSB", "cmyka:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("bfffbfff00007f7fc0c0".repeat(513));
    });
