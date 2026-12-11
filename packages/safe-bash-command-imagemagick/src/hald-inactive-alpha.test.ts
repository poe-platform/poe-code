import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Hald initializes inactive alpha to opaque.

for (const depth of ["8", "16"])
it.each([
    { alpha: ["-alpha", "Discrete"], selection: ["-channel", "R"], opacity: "ff" },
    { alpha: ["-alpha", "Deactivate"], selection: ["-channel", "R"], opacity: "ff" },
    { alpha: [], selection: ["-channel", "R"], opacity: "80" },
    { alpha: ["-alpha", "Discrete"], selection: [], opacity: "ff" },
])(`sync, depth=${depth}: initializes Hald alpha for $alpha $selection`, async ({ alpha, selection, opacity }) => {
    const args = ["xc:#20406080", ...alpha, "(", "hald:2", ")", ...selection,
        "-hald-clut", "+channel", "-depth", depth, "-endian", "MSB", "rgba:/out"];
    const files = new Map<string, Uint8Array>();

    {
        expect(runMagickCliSync(args, files))
            .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(depth === "8" ? `204060${opacity}` : `202040406060${opacity}${opacity}`);
});
