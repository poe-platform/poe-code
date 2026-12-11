import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";
import fixture from "./identify-inline-palette-fixture.json" with { type: "json" };

// PDFium gray8 reference: 256 palette slots, 185 used shades.
// Summary suffixes and formatted properties verified with ImageMagick 7.1.2.

for (const ping of [[], ["-ping"], ["+ping"]])
it.each([
    { selector: "", dimensions: "200x200", canvas: "200x200+0+0", colors: 185 },
    { selector: "[200x200]", dimensions: "200x200", canvas: "200x200+0+0", colors: 185 },
    { selector: "[90x70+40+35]", dimensions: "90x70", canvas: "200x200+40+35", colors: 113 },
    { selector: "[80x80]", dimensions: "80x80", canvas: "80x80+0+0", colors: 495 }
])(`keeps inline palette slots consistent with storage class (sync, ${ping}): $selector`, async ({ selector, dimensions, canvas, colors }) => {
    const bytes = Buffer.from(fixture.base64, "base64"), path = "/input.png";

    const files = new Map([[path, bytes]]);

    for (const formatted of [false, true]) {
        const args = [...ping, ...(formatted ? ["-format", "%r|%k|%[type]|%G|%wx%h"] : []), path + selector];

        const result = runIdentifyCliSync(args, files);
        const transformed = ping[0] === "+ping" || formatted && ping[0] !== "-ping";
        const palette = !transformed || selector !== "[80x80]";
        const stdout = formatted
            ? `${palette ? "PseudoClass" : "DirectClass"} Gray |${ping[0] === "-ping" ? 1 : colors}|Grayscale|200x200|${transformed ? dimensions : "200x200"}`
            : `${transformed ? dimensions : "200x200"} ${transformed ? canvas : "200x200+0+0"} 8-bit Grayscale Gray${palette ? " 256c" : ""} 1188B 0.000u 0:00.000\n`;
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        if (formatted) expect(result.stdout).toBe(stdout);
        else expect(result.stdout.endsWith(stdout)).toBe(true);
    }
});
