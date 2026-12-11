import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Four-bit PNG with duplicate red entries, unused colors, and non-palette raster order.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAADBAMAAABG2rP1AAAAMFBMVEX/AAAA/wAAAP//AABkMhQAZJb///8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC7dSOKAAAAEUlEQVR4nGNwZGUwD2dQdgQABSoBOc0JSuMAAAAASUVORK5CYII=", "base64");
// Native ImageMagick 7.1.2-35 Q16-HDRI reference results.
const directCycle = "ff0000ff006496ff00ff00ff0000ffff00ff00ff643214ff0000ffff643214ff000000ff00ff00ffff0000ff006496ff";
const cases = [
    { space: "Lab", info: "DirectClass CIELab |cielab  3.0", cycle: directCycle },
    { space: "XYZ", info: "DirectClass XYZ |xyz  3.0", cycle: directCycle },
    { space: "HSL", info: "DirectClass HSL |hsl  3.0", cycle: directCycle },
    { space: "sRGB", info: "PseudoClass sRGB |srgb  4.0", cycle: "006496ff0000ffff00ff00ffffffffff643214ff000000ffffffffff000000ffff0000ff643214ff006496ff0000ffff" },
    { space: "CMYK", info: "DirectClass CMYK |cmyk  4.0", cycle: directCycle },
];

    for (const outputKind of ["metadata", "cycle pixels", "cycle metadata"] as const) {
        it.each(cases)(`sync: indexed $space ${outputKind}`, async ({ space, info, cycle: pixels }) => {
            const cycle = outputKind !== "metadata", raw = outputKind === "cycle pixels";
            const args = ["pal.png", "-colorspace", space, "-colorspace", space, ...(cycle ? ["-cycle", "1"] : []), ...(raw
                ? ["-colorspace", "sRGB", "-depth", "8", "rgba:out"]
                : ["-format", "%r|%[channels]", "info:out"])];
            const files = new Map<string, Uint8Array>([["pal.png", input]]);

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("out")!;
            expect(Buffer.from(output).toString(raw ? "hex" : "utf8")).toBe(raw ? pixels : cycle ? "PseudoClass sRGB |srgb  4.0" : info);
        });
    }
