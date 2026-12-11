import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI output, including low-contrast and constant controls.
for (const operations of [["-type", "Bilevel"], ["-monochrome"], ["+dither", "-monochrome"]]) {

        it.each([
            { colors: ["303030", "404040"], unique: false, hex: "000000ffffffffff" },
            { colors: ["a0a0a0", "b0b0b0"], unique: true, hex: "000000ffffffffff" },
            { colors: ["101010", "e0e0e0"], unique: true, hex: "000000ffffffffff" },
            { colors: ["303030", "303030"], unique: true, hex: "000000ff" },
            { colors: ["b0b0b0", "b0b0b0"], unique: true, hex: "ffffffff" },
        ])(`sync: ${operations.join(" ")} preserves contrast for $colors (unique=$unique)`, async ({ colors, unique, hex }) => {
            const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

            const argv = [...colors.map(color => `xc:#${color}`), "+append", ...operations, ...(unique ? ["-unique-colors"] : []), "-depth", "8", "rgba:out"];

            const result = runConvertCliSync(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            expect(Buffer.from(files.get("out")!).toString("hex")).toBe(hex);
        });

}
