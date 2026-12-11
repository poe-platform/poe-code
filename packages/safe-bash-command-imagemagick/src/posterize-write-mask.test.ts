import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    // ImageMagick 7.1.2-35 Q16-HDRI (aarch64) reference RGBA8 bytes.
    it.each([
        ...["Riemersma", "FloydSteinberg"].flatMap(dither => [
            { color: "#109477", mask: ["-write-mask", "xc:gray50"], dither, levels: 2, hex: "04e41eff" },
            { color: "#109477", mask: ["-write-mask", "xc:white"], dither, levels: 2, hex: "109477ff" },
            { color: "#109477", mask: ["-write-mask", "xc:black"], dither, levels: 2, hex: "00ff00ff" },
        ]),
        { color: "#109477", mask: ["-write-mask", "xc:gray50"], dither: "None", levels: 2, hex: "08ca3bff" },
        { color: "#10947780", mask: ["-write-mask", "xc:gray50"], dither: "Riemersma", levels: 2, hex: "01090780" },
        { color: "#65ab31", mask: ["-write-mask", "xc:gray25"], dither: "Riemersma", levels: 2, hex: "06fa03ff" },
        { color: "#65ab31", mask: ["-write-mask", "xc:gray75"], dither: "Riemersma", levels: 2, hex: "39d01bff" },
        ...[["-region", "1x1+0+0"], ["-write-mask", "xc:black"]].map(mask => ({ color: "#65ab31", mask, dither: "Riemersma", levels: 4, hex: "55aa55ff" })),
        { color: "#65ab31", mask: [], dither: "Riemersma", levels: 4, hex: "55aa55ff" },
        { color: "#65ab31", mask: ["-region", "1x1+0+0"], dither: "None", levels: 4, hex: "55aa55ff" },
    ])(`sync: posterize $color with $mask, $dither`, async ({ color, mask, dither, levels, hex }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-seed", "42", `xc:${color}`, ...mask, "-dither", dither, "-posterize", String(levels), "+write-mask", "-depth", "8", "rgba:out.rgba"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out.rgba")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
