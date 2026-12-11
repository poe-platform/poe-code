import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including untouched round-trip controls.

    it.each([
        { options: ["-contrast"], format: "rgba", expected: "2da05880" },
        { options: ["+contrast"], format: "rgba", expected: "3ba06080" },
        { options: ["-contrast"], format: "cmyka", expected: "b700735f80" },
        { options: ["+contrast"], format: "cmyka", expected: "a100655f80" },
        { options: [], format: "rgba", expected: "34a05c80" },
    ])(`sync: CMYK $options to $format`, async ({ options, format, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#34a05c80", "-colorspace", "CMYK", ...options,
            ...(format === "rgba" ? ["-colorspace", "sRGB"] : []), "-depth", "8", `${format}:/out`];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
