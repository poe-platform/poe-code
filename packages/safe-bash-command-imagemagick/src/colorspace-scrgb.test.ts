import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: red, muted green, blue.
const input = Buffer.from("50360a3320310a3235350aff00002080400000ff", "hex");

it.each([
    { space: "scRGB", operation: ["-channel", "R", "-separate"], expected: "ffffff040404000000" },
    { space: "scRGB", operation: ["-channel", "G", "-separate"], expected: "000000373737000000" },
    { space: "scRGB", operation: ["-channel", "B", "-separate"], expected: "0000000d0d0dffffff" },
    { space: "scRGB", operation: ["-colorspace", "sRGB"], expected: "ff00002080400000ff" },
    { space: "ScRgB", operation: ["-colorspace", "RGB", "-colorspace", "scRGB"], expected: "ff000004370d0000ff" },
])(`sync: converts $space with $operation`, async ({ space, operation, expected }) => {

    const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

    const argv = ["/in.ppm", "-colorspace", space, ...operation, "-depth", "8", "rgb:/out.raw"];

    const stderr = "";
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
