import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray inputs retain colored virtual pixels in -poly.

for (const output of ["rgba:-", "PNG32:-"])
it.each([
    { background: "red", size: "1x1", expected: "2f2f2f80ff0000ff" },
    { background: "lime", size: "1x1", expected: "2f2f2f8000ff00ff" },
    { background: "#77777770", size: "1x1", expected: "2f2f2f8077777770" },
    { background: "red", size: "2x1", expected: "2f2f2f802f2f2f80" },
])(`sync, ${output}: Gray polynomial with $background background and $size source`, async ({ background, size, expected }) => {

    const argv = ["-size", "2x1", "xc:#27548380", "-size", size, "xc:#12345680",
        "-colorspace", "Gray", "-background", background, "-virtual-pixel", "Background",
        "-poly", "0,1,1,1", "-colorspace", "sRGB", "-depth", "8", output];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(output === "rgba:-" ? bytes : decodeImage(bytes).data).toString("hex")).toBe(expected);
});

it("keeps a Gray source's unselected color channel out of every output color channel", () => {
    const result = runMagickCliSync([
        "xc:#27548380", "-colorspace", "Gray",
        "(", "xc:#12345680", "-colorspace", "Gray", "-channel", "Alpha", ")",
        "-poly", "0,1,1,1", "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:-",
    ], new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("00000080");
});
