import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete row-major RGBA8 output.
const cases = [
    { name: "shadow color", shadow: true, output: ["-colorspace", "sRGB"], pixel: "2fbfdf66" },
    { name: "shadow black ink", shadow: true, output: ["-channel", "K", "-separate"], pixel: "000000ff" },
    { name: "unchanged color", shadow: false, output: ["-colorspace", "sRGB"], pixel: "5080c080" },
];

it.each(cases)(`sync: renders CMYK $name`, async ({ shadow, output, pixel }) => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out", keep]]);

    const args = ["-size", "3x2", "xc:#5080c080", "-colorspace", "CMYK", "-background", "#d04020",
        ...(shadow ? ["-shadow", "80x0+0+0"] : []), ...output, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(pixel.repeat(6));
});
