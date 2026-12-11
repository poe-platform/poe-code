import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "../../../tests/fixtures/media/psb-input-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35: magick -size 4x4 xc:red xc:blue +append -depth 8 -compress None/RLE in.psb/psd
// Native reads both spellings as an 8x4 composite and layer, each with four red then four blue pixels per row.
const pixels = ("ff0000".repeat(4) + "0000ff".repeat(4)).repeat(4);
for (const format of ["psb", "psd"] as const) for (const compression of ["none", "rle"] as const) {
    for (const prefix of ["", `${format}:`]) for (const selector of ["", "[0]", "[1]"]) {

            it(`reads native ${format} ${compression} ${prefix || "unprefixed"}${selector} (sync)`, async () => {
                const fixture = Buffer.from(fixtures[`${format}_${compression}`], "base64");
                const path = `/in.${format}`;
                const files = new Map([[path, fixture]]);

                const argv = [`${prefix}${path}${selector}`, "-depth", "8", "rgb:/out"];

                const result = runConvertCliSync(argv, files);
                expect(result.stderr).toBe("");
                expect(result.exitCode).toBe(0);
                const output = Buffer.from(files.get("/out")!);
                expect(output.toString("hex")).toBe(pixels.repeat(selector ? 1 : 2));
            });

    }
}
