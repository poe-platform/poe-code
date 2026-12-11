import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: an opaque inline Gray operand has one channel.

for (const output of ["rgb:-", "PNG24:-"])
it.each([
    { space: "Gray", operation: "Multiply", expected: "6a0000" },
    { space: "Gray", operation: "Mean", expected: "aa4028" },
    { space: "sRGB", operation: "Multiply", expected: "6a4028" },
    { space: "sRGB", operation: "Mean", expected: "aa8068" },
])(`sync, ${output}: $operation with an opaque inline $space operand`, async ({ space, operation, expected }) => {

    const argv = ["xc:#d48050", "(", "xc:#808080", "-colorspace", space, ")",
        "-evaluate-sequence", operation, "-depth", "8", output];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    const pixel = output === "rgb:-" ? bytes : decodeImage(bytes).data.subarray(0, 3);
    expect(Buffer.from(pixel).toString("hex")).toBe(expected);
});
