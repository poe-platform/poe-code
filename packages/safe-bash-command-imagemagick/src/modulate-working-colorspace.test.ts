import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: xc:#d8006bec -colorspace SPACE
// -modulate VALUE -depth 8 rgba:-. Modulation relabels the working channels sRGB.
const samples = [
    ["HSL", "100", [234, 255, 108, 236]],
    ["HSL", "80,60,120", [113, 211, 79, 236]],
    ["HSB", "100", [234, 255, 216, 236]],
    ["HSB", "80,60,120", [148, 228, 160, 236]],
] as const;

    for (const outputMode of ["direct", "convert", "info"]) {
        it.each(samples)(`modulates working %s with %s via sync, output=${outputMode}`, async (space, value, expected) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#d8006bec", "-colorspace", space, "-modulate", value,
                ...(outputMode === "info" ? ["-format", "%[colorspace]", "info:"]
                    : [...(outputMode === "convert" ? ["-colorspace", "sRGB"] : []), "PNG32:/out.png"])];

            const stdout = "";
            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            if (outputMode === "info") {
                expect((typeof result.stdout === "string" ? result.stdout : stdout).trim()).toBe("sRGB");
                return;
            }
            const output = files.get("/out.png")!;
            expect([...decodeImage(output).data]).toEqual(expected);
        });
    }

// ImageMagick 7.1.2-35 Q16-HDRI reference; also verified with 7.1.2-31.

    it.each([
        ["CMYK", "80,110,125", "910b0080"],
        ["CMYK", "100,100,100", "ac006c80"],
        ["HSI", "80,110,125", "4f646080"],
        ["HSI", "100,100,100", "647c6580"],
        ["Lab", "80,110,125", "7e3e5280"],
        ["Lab", "100,100,100", "96519a80"],
        ["Oklch", "80,110,125", "ffb5ff80"],
        ["Oklch", "100,100,100", "a024ff80"],
        ["HSL", "80,110,125", "4f696780"],
        ["HSL", "100,100,100", "65826a80"],
    ])(`relabels %s working samples for modulation %s via sync`, async (space, value, hex) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#34a05c80", "-colorspace", space!, "-modulate", value!,
            "-format", "%[colorspace]", "-write", "info:/space",
            "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        const label = files.get("/space")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
        expect(new TextDecoder().decode(label)).toBe("sRGB");
    });
