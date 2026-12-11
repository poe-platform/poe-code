import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results, including no-extraction and sRGB controls.

    it.each([
        { space: "HSL", unique: true, hex: "60ff5300" },
        { space: "Lab", unique: true, hex: "ff00ff00" },
        { space: "sRGB", unique: true, hex: "48cfff00" },
        { space: "CMYK", unique: true, hex: "fff10000" },
        { space: "HSL", unique: false, hex: "60ff5340" },
        { space: "Lab", unique: false, hex: "ff00ff40" },
    ])(`sync: reactivates disassociated $space alpha after unique-colors=$unique`, async ({ space, unique, hex }) => {
        const argv = ["xc:#12345640", "-colorspace", space, "-alpha", "disassociate",
            ...(unique ? ["-unique-colors"] : []), "-alpha", "activate", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
