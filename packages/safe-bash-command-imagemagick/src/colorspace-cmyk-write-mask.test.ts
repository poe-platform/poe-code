import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: protected channels retain their input samples.

for (const repeats of [1, 513])
it.each([
    { name: "enter CMYK", before: [], space: "CMYK", coder: "cmyk", masked: "d46a006c1c599600", unmasked: "d46a006ccf680069" },
    { name: "leave CMYK", before: ["-colorspace", "CMYK"], space: "sRGB", coder: "rgb", masked: "195693cf6800", unmasked: "1956931c5996" },
].flatMap(test => ["active", "cleared", "none"].map(mask => ({ ...test, mask }))))(
    `sync, ${repeats} pairs: $name with $mask mask`, async ({ before, space, coder, masked, unmasked, mask }) => {
        const files = new Map([
            ["/in.ppm", Buffer.concat([Buffer.from(`P6\n${repeats * 2} 1\n255\n`), Buffer.from("1956931c5996".repeat(repeats), "hex")])],
            ["/mask.pgm", Buffer.concat([Buffer.from(`P5\n${repeats * 2} 1\n255\n`), Buffer.from("00ff".repeat(repeats), "hex")])],
        ]);

        const argv = ["/in.ppm", ...before, ...(mask === "none" ? [] : ["-write-mask", "/mask.pgm"]),
            ...(mask === "cleared" ? ["+write-mask"] : []), "-colorspace", space,
            ...(mask === "active" ? ["+write-mask"] : []), "-depth", "8", `${coder}:/out`];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe((mask === "active" ? masked : unmasked).repeat(repeats));
    });
