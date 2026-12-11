import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: xc:#257bd680 -modulate VALUE -depth 8 rgba:dest.

    it.each([
        ["+120,75,133", "975fce80"],
        ["+0x78,75,133", "975fce80"],
        ["120,75,133", "975fce80"],
        ["120", "4d95e080"],
        ["0x78,75,133", "00000080"],
    ])(`reads modulation components after signed brightness %s via sync`, async (value, hex) => {
        const files = new Map<string, Uint8Array>([["/dest", Buffer.from("KEEP")]]);

        const args = ["xc:#257bd680", "-modulate", value, "-depth", "8", "rgba:/dest"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/dest")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
