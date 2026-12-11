import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each(["3x1", "%[option:win]", "%[fx:w]x1", "bad", "%[option:invalid]"])(`expands local threshold window %s via sync`, async geometry => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["out", original]]);

        const args = ["xc:#20709040", "xc:#804020a0", "xc:#a070a0ee", "+append",
            "-set", "option:win", "3x1", "-set", "option:invalid", "bad", "-lat", geometry, "-depth", "8", "rgba:out"];

        const result = runConvertCliSync(args, files);
        const invalid = geometry === "bad" || geometry === "%[option:invalid]";
        expect(result.exitCode, String(result.stderr)).toBe(invalid ? 1 : 0);
        const output = files.get("out")!;
        // Native ImageMagick 7.1.2-35 Q16-HDRI, complete RGBA8 output.
        expect(Buffer.from(output).toString("hex")).toBe(invalid ? "4b454550" : "00ffff00ff0000ffffffffff");
    });
