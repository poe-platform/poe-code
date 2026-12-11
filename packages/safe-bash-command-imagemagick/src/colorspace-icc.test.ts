import { readImageMetadata, decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";
import fixture from "./colorspace-icc-fixture.json" with { type: "json" };

// 3x3 reduction of LibreOffice tdf138818.tif, retaining its Dot Gain 15% ICC.
const input = Buffer.from(fixture.gray, "base64");

// ImageMagick 7.1.2-35 Q16-HDRI exact RGBA samples.
const pixels = [222,222,222,255,152,152,152,255,194,194,194,255,147,147,147,255,90,90,90,255,165,165,165,255,12,12,12,255,42,42,42,255,36,36,36,255];

it.each([
    { options: [], keep: true },
    { options: ["-colorspace", "Gray"], keep: true },
    { options: ["-set", "colorspace", "sRGB"], keep: true },
    { options: ["-type", "TrueColor"], keep: true },
    { options: ["-colorspace", "sRGB"], keep: false },
    { options: ["-colorspace", "sRGB", "-type", "TrueColor"], keep: false },
    { options: ["-colorspace", "sRGB", "+profile", "icc"], keep: false },
])(`sync: ICC with $options`, async ({ options, keep }) => {

    const files = new Map([["/input.png", new Uint8Array(input)]]);

    const args = ["/input.png", "-set", "comment", "preserved", ...options, "/output.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("/output.png")!;
    const metadata = readImageMetadata(output);
    expect(metadata.properties?.comment).toBe("preserved");
    expect(metadata.icc).toEqual(keep ? readImageMetadata(input).icc : undefined);
    expect(Array.from(decodeImage(output).data)).toEqual(pixels);
});
