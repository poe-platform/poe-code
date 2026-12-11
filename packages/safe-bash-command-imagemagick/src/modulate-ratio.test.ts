import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: xc:#257bd680 -modulate VALUE -depth 8 rgba:dest.

    it.each([
        { value: "120:75", hex: "02020280" },
        { value: "1.6,0", hex: "02020280" },
        { value: "4:1", hex: "05050580" },
        { value: "4,0", hex: "05050580" },
        { value: "1:4", hex: "00000080" },
        { value: "0.25,0", hex: "00000080" },
        { value: "100", hex: "257bd680" },
        // Ratio geometry sets saturation to 1%, which is visible at higher brightness.
        { value: "100:1", hex: "7d7d7e80" },
        { value: "100,1", hex: "7d7d7e80" },
    ])(`sync: modulates $value and replaces existing output`, async ({ value, hex }) => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/dest", original]]);

        const args = ["xc:#257bd680", "-modulate", value, "-depth", "8", "rgba:/dest"];

        const result = runConvertCliSync(args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/dest")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
