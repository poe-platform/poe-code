import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels, RGBA16 big-endian.

    it.each([
        { first: "Gray", second: "sRGB", selected: 0, expected: "96406a6a1edf9bdb" },
        { first: "Gray", second: "sRGB", selected: 1, expected: "9640000000000000" },
        { first: "sRGB", second: "CMYK", selected: 0, expected: "c3c3886154189bdb" },
        { first: "sRGB", second: "CMYK", selected: 1, expected: "fa39ffffffff0000" },
        { first: "CMYK", second: "sRGB", selected: 0, expected: "4842ffffffff0000" },
    ])(`sync: poly $first/$second with Red selected on source $selected`, async ({ first, second, selected, expected }) => {
        const argv = ["xc:#173e5970", "xc:#b56829cf"].flatMap((input, index) => [
            "(", input, "-colorspace", index === 0 ? first : second,
            ...(index === selected ? ["-channel", "Red"] : []), ")",
        ]);
        argv.push("-poly", "0.25,1,0.75,1", "+channel", "-colorspace", "sRGB",
            "-depth", "16", "-endian", "MSB", "rgba:-");

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
