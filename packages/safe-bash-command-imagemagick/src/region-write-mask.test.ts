import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: regions and write masks replace the same restriction.

it.each([
    { selection: ["-region", "1x1+0+0", "-write-mask", "/mask.pgm"], hex: "0d1e4f1466c2" },
    { selection: ["-write-mask", "/mask.pgm", "-region", "1x1+0+0"], hex: "f2e1b0eb993d" },
    { selection: ["-write-mask", "/mask.pgm", "+region"], hex: "f2e1b01466c2" },
    { selection: ["-region", "1x1+0+0", "+write-mask"], hex: "f2e1b01466c2" },
    { selection: ["-write-mask", "/mask.pgm"], hex: "0d1e4f1466c2" },
    { selection: ["-region", "1x1+0+0"], hex: "f2e1b0eb993d" },
    { selection: ["-write-mask", "/mask.pgm", "+write-mask"], hex: "f2e1b01466c2" },
    { selection: ["-region", "1x1+0+0", "+region"], hex: "f2e1b01466c2" }
])(`sync: $selection`, async ({ selection, hex }) => {
    const files = new Map([
        ["/a.ppm", new TextEncoder().encode("P3\n2 1\n255\n13 30 79 235 153 61\n")],
        ["/mask.pgm", new TextEncoder().encode("P2\n2 1\n255\n255 0\n")],
        ["/out", new TextEncoder().encode("KEEP")]
    ]);

    const argv = ["/a.ppm", ...selection, "-negate", "-endian", "MSB", "-depth", "8", "rgb:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(hex);
});
