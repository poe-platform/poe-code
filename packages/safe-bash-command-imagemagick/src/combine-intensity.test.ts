import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, 8-bit RGBA destination bytes.
const cases = [
    { settings: ["-intensity", "Average"], hex: "555555ff" },
    { settings: ["-intensity", "Brightness"], hex: "ffffffff" },
    { settings: ["-intensity", "Lightness"], hex: "808080ff" },
    { settings: ["-intensity", "RMS"], hex: "939393ff" },
    { settings: ["-intensity", "Rec601Luma"], hex: "4c961dff" },
    { settings: ["-intensity", "Rec709Luma"], hex: "36b612ff" },
    { settings: ["-intensity", "Average", "+intensity"], hex: "36b612ff" },
    { settings: [], hex: "36b612ff" }
];

    it.each(cases)(`sync: combine honors $settings`, async ({ settings, hex }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:red", "xc:lime", "xc:blue", ...settings, "-combine", "+intensity", "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
