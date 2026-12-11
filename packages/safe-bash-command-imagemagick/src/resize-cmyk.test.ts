import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI RGBA8 reference pixels.

    it.each([
        { space: "CMYK", operation: ["-resize", "1x1"], output: "rgba", expected: "45416a90" },
        { space: "CMYK", operation: ["-scale", "1x1"], output: "rgba", expected: "45416a90" },
        { space: "CMYK", operation: ["-thumbnail", "1x1"], output: "rgba", expected: "45416a90" },
        { space: "CMYK", operation: ["-filter", "point", "-resize", "1x1"], output: "rgba", expected: "a0403060" },
        { space: "CMYK", operation: ["-filter", "triangle", "-resize", "1x1"], output: "rgba", expected: "45416a90" },
        ...["-resize", "-scale", "-thumbnail"].map(operation => ({ space: "CMYK", operation: [operation, "1x1"], output: "cmyka", expected: "80883c7490" })),
        { space: "sRGB", operation: ["-resize", "1x1"], output: "rgba", expected: "4b406590" },
    ])(`sync: filters $space $operation $output`, async ({ space, operation, expected, output }) => {

        const files = new Map<string, Buffer>();
        const args = ["xc:#204080c0", "xc:#a0403060", "+append", "-colorspace", space, ...operation, ...(output === "rgba" ? ["-colorspace", "sRGB"] : []), "-depth", "8", `${output}:/out`];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const actual = files.get("/out")!;
        expect(Buffer.from(actual).toString("hex")).toBe(expected);
    });
