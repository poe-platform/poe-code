import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: the fourth plane contributes intensity, not alpha.

for (const alpha of [true, false])
it.each([
    { colorspace: "RGB", rgb: "3e4b92" },
    { colorspace: "Lab", rgb: "005739" },
    { colorspace: "HSI", rgb: "94bb67" },
    { colorspace: "sRGB", rgb: "3e4b92" },
])(`sync: +combine $colorspace uses the supplied alpha plane (base alpha=${alpha})`, async ({ colorspace, rgb }) => {

    const files = new Map<string, Uint8Array>();
    const args = [`xc:#124578${alpha ? "90" : ""}`, "xc:#75432180", "xc:#22bb4499", "xc:#ddeeff88",
        "+combine", colorspace, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(`${rgb}${alpha || colorspace === "sRGB" ? "ec" : "ff"}`);
});
