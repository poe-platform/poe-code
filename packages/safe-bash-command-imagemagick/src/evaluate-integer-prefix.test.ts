import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI: signed hex, decimal leading zeros, and channel isolation.

    it.each([
        ["Set", "0x2000", "2000"],
        ["Set", "+0x2000", "2000"],
        ["Set", "0X2000", "2000"],
        ["Add", "-0x2000", "1434"],
        ["Add", "-8192", "1434"],
        ["Set", "8192", "2000"],
        ["Set", "4", "0004"],
        ["Set", "64", "0040"],
        ["Set", "0100", "0064"],
        ["Set", "0x20%", "51ec"],
    ])(`sync: %s %s preserves native Q16 precision`, async (operator, operand, expected) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#345caa80", "-channel", "R", "-evaluate", operator, operand,
            "+channel", "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(`${expected}5c5caaaa8080`);
    });
