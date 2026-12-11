import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7: magick in.ppm -units PixelsPerInch -density 36x72 in.psd
// PPM raster: ff000000ff000000ffffee00991177245384 (3 by 2).
const fixture = Buffer.from("OEJQUwABAAAAAAAAAAMAAAACAAAAAwAIAAMAAAAAAAAAHDhCSU0D7QAAAAAAEAAkAAEAAQABAEgAAQABAAEAAABiAAAAWgABAAAAAAAAAAAAAAACAAAAAwADAAAAAAAIAAEAAAAIAAIAAAAIOEJJTW5vcm3/AAEAAAAADAAAAAAAAAAAAkwxAAAA/wAA/5kkAAAA/wDuEVMAAAAA/wB3hAAAAAAAAP8AAP+ZJAD/AO4RUwAA/wB3hA==", "base64");
const pixels = "ff000000ff000000ffffee00991177245384";

    it.each(["[0]", "[1]", "", "[1,0]"])(`reads native PSD composite and layers (sync, %s)`, async selector => {
        const files = new Map([["/in.psd", fixture]]);

        const args = [`/in.psd${selector}`, "-depth", "8", "rgb:/out.raw"];
        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(pixels.repeat(selector === "" || selector === "[1,0]" ? 2 : 1));
    });
