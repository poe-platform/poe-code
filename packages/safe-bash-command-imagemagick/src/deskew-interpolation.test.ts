import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const cases = [
    ["nearest", "ebddf3ffebddf3ffebddf3ffebddf3ffebddf3ffebddf3ff"],
    ["average", "ebddf3ffebddf3ffebddf3ff818ca7ff818ca7ff818ca7ff"],
    ["spline", "ebddf3ffebddf3ffeaddf3ffc0bcd4ffb4b3cbffa7a9c2ff"],
    ["catrom", "ecddf3ffeddff5fff0e1f7ffe3d7edffd3cae1ffbfbbd3ff"],
    ["background", "ffffffffffffffffffffffffffffffffffffffffffffffff"],
    ["bilinear", "ebddf3ffebddf3ffebddf3ffddd2e9ffc9c3daffb5b4ccff"]
] as const;

// Native ImageMagick 7.1.2-35 Q16-HDRI, with Point filtering throughout.

    it.each(cases)(`sync: deskew honors %s interpolation with Point filtering`, async (method, expected) => {
        const header = new TextEncoder().encode("P6\n32 12\n255\n");
        const input = new Uint8Array(header.length + 32 * 12 * 3);
        input.set(header);
        for (let y = 0; y < 12; y++) for (let x = 0; x < 32; x++) {
            const stripe = x > 2 && x < 29 && Math.abs(y - 3 - Math.floor(x / 8)) <= 1;
            input.set(stripe ? [22, 58, 90] : [235, 221, 243], header.length + (y * 32 + x) * 3);
        }
        const files = new Map([["/in.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["/in.ppm", "-filter", "point", "-interpolate", method, "-deskew", "40%", "+repage", "-crop", "3x2+12+4", "-depth", "8", "rgba:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
