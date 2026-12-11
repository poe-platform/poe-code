import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { geometry: "3x3+150%", window: "3x3+150%", valid: true },
        { geometry: "%[option:win]", window: "3x3+150%", valid: true },
        { geometry: "unknown", window: "3x3+150%", valid: false },
        { geometry: "%[option:win]", window: "unknown", valid: false },
        { geometry: "%[option:win]", window: "1001x3+150%", valid: false },
    ])(`validates expanded mean-shift geometry $geometry ($window) via sync`, async ({ geometry, window, valid }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["out", original]]);

        const args = ["xc:#10203012", "xc:#8090a093", "xc:#a0b0d0b5", "+append",
            "-set", "option:win", window, "-mean-shift", geometry,
            "-set", "option:win", "invalid", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        const diagnostic = String(result.stderr);
        expect(result.exitCode, diagnostic).toBe(valid ? 0 : 1);
        expect(diagnostic.toLowerCase()).toEqual(valid ? "" : expect.stringContaining("mean-shift"));
        const output = files.get("out")!;
        // Native ImageMagick 7.1.2-35 Q16-HDRI, complete RGBA8 output.
        expect(Buffer.from(output).toString("hex")).toBe(valid ? "2636465f708093b39aaac6e1" : "4b454550");
    });
