import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains both near-black colors after conversion.

    for (const space of ["Lab", "XYZ", "Luv", "sRGB"]) {
        it.each(["count", "palette", "roundtrip"])(`preserves near-black ${space} colors (sync, %s)`, async operation => {
            const files = new Map<string, Uint8Array>();

            const args = ["xc:#000100010001", "xc:#000200020002",
                ...(operation === "roundtrip" ? [] : ["xc:#000100010001"]), "+append", "-colorspace", space,
                ...(operation === "count" ? ["-format", "%k/%[colors]", "info:/out"]
                    : [...(operation === "palette" ? ["-unique-colors"] : []), "-colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:/out"])];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString(operation === "count" ? "utf8" : "hex"))
                .toBe(operation === "count" ? "2/2" : "000100010001ffff000200020002ffff");
        });
    }
