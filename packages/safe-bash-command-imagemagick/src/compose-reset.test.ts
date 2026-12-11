import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8 output.

    it.each([
        { options: ["-compose", "Copy", "+compose"], hex: "ba4125f6" },
        { options: ["-compose", "Copy"], hex: "c04020ed" },
        { options: ["-compose", "Over"], hex: "ba4125f6" },
        { options: [], hex: "ba4125f6" },
        { options: ["+compose"], hex: "ba4125f6" },
        { options: ["-compose", "Copy", "+compose", "-compose", "Copy"], hex: "c04020ed" }
    ])(`sync: $options matches native composition`, async ({ options, hex }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:#2060b080", "xc:#c04020ed", ...options, "-composite", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
