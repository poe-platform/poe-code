import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference bytes; CMYK black and alpha stay unchanged.

    it.each([
        { name: "CMYK round trip", operations: ["-colorspace", "CMYK", "-colorspace", "sRGB"], format: "rgba", expected: "4080a080" },
        { name: "original inks", operations: ["-colorspace", "CMYK"], format: "cmyka", expected: "9933005f80" },
        { name: "shifted CMYK round trip", operations: ["-colorspace", "CMYK", "-blue-shift", "1.5", "-colorspace", "sRGB"], format: "rgba", expected: "40505880" },
        { name: "shifted inks", operations: ["-colorspace", "CMYK", "-blue-shift", "1.5"], format: "cmyka", expected: "9980735f80" },
        { name: "sRGB shift", operations: ["-colorspace", "sRGB", "-blue-shift", "1.5", "-colorspace", "sRGB"], format: "rgba", expected: "a0b0b880" },
    ])(`sync: blue-shift preserves working samples for $name`, async ({ operations, format, expected }) => {
        const argv = ["xc:#4080a080", ...operations, "-depth", "8", `${format}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const hex = Buffer.from(files.get("/out")!).toString("hex");
        expect(hex).toBe(expected);
    });
