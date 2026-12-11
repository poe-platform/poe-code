import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw 8-bit CMYK without alpha encoding.

    it.each([
        { colors: ["12345640", "001122ff"], operations: ["-alpha", "disassociate", "-unique-colors"], hex: "ff8000ddffff00ff" },
        { colors: ["56341240", "221100ff"], operations: ["-alpha", "disassociate", "-unique-colors"], hex: "0080ffdd00ffffff" },
        { colors: ["34561240", "112200ff"], operations: ["-alpha", "disassociate", "-unique-colors"], hex: "8000ffddff00ffff" },
        { colors: ["001122ff", "12345640", "001122ff"], operations: ["-alpha", "disassociate", "-unique-colors"], hex: "ff8000ddffff00ff" },
        { colors: ["12345640", "001122ff"], operations: ["-alpha", "disassociate", "-unique-colors", "-unique-colors"], hex: "ff8000ddffff00ff" },
        { colors: ["12345640", "001122ff"], operations: ["-alpha", "disassociate"], hex: "ffff00ffff8000dd" },
        { colors: ["12345640", "001122ff"], operations: ["-unique-colors"], hex: "ca6500a9ff8000dd" },
    ])(`sync: orders CMYK inks for $colors after $operations`, async ({ colors, operations, hex }) => {
        const argv = [...colors.map(color => `xc:#${color}`), "+append", "-colorspace", "CMYK", ...operations,
            "-depth", "8", "cmyk:/out"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
