import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Black/White fill CMYK channel samples,
// so their virtual pixels become white/black after conversion to sRGB.

for (const png of [false, true])
it.each([
    { space: "CMYK", method: "Black", size: "1x1", expected: "12345680ffffffff" },
    { space: "CMYK", method: "White", size: "1x1", expected: "12345680000000ff" },
    { space: "CMYK", method: "Edge", size: "1x1", expected: "1234568012345680" },
    { space: "sRGB", method: "Black", size: "1x1", expected: "12345680000000ff" },
    { space: "sRGB", method: "White", size: "1x1", expected: "12345680ffffffff" },
    { space: "CMYK", method: "Black", size: "2x1", expected: "1234568012345680" },
])(`sync, png=${png}: poly $space $method virtual pixels with $size input`, async ({ space, method, size, expected }) => {
    const argv = ["-size", "2x1", "xc:#27548380", "-size", size, "xc:#12345680",
        "-colorspace", space, "-virtual-pixel", method, "-poly", "0,1,1,1",
        "-colorspace", "sRGB", "-depth", "8", png ? "PNG32:-" : "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(png ? decodeImage(bytes).data : bytes).toString("hex")).toBe(expected);
});
