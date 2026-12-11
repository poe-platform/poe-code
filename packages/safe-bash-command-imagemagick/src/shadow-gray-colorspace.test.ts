import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: shadows use independent RGB channels even for neutral backgrounds.
const cases = [
    { name: "default white", background: [], pixel: "00ffff80" },
    { name: "black", background: ["-background", "black"], pixel: "ff000080" },
    { name: "neutral gray", background: ["-background", "#555555"], pixel: "aa555580" },
    { name: "red", background: ["-background", "red"], pixel: "00000080" },
];

    for (const space of ["Gray", "sRGB"]) {
        it.each(cases)(`keeps RGB shadow channels with $name background (${space}, sync)`, async ({ background, pixel }) => {

            const files = new Map<string, Uint8Array>();
            const args = ["xc:#345caa80", "-colorspace", space, ...background, "-shadow", "100x0+0+0",
                "-format", "%[colorspace]", "-write", "info:/space", "-channel", "R", "-negate", "+channel",
                "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const colorspace = files.get("/space")!;
            const output = files.get("/out")!;
            expect.soft(new TextDecoder().decode(colorspace)).toBe("sRGB");
            expect(Buffer.from(output).toString("hex")).toBe(pixel);
        });
    }
