import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Set percentages use QuantumRange + 1.

    it.each([
        ["Set", "75%", "c000"],
        ["Set", "49152", "c000"],
        ["Set", "49151.25", "bfff"],
        ["Add", "75%", "c000"],
        ["Set", "0%", "0000"],
        ["Set", "100%", "ffff"],
    ])(`sync: %s %s preserves native Q16 precision`, async (operator, operand, expected) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:black", "-channel", "G", "-evaluate", operator, operand,
            "-separate", "+channel", "-depth", "16", "-endian", "MSB", "gray:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
