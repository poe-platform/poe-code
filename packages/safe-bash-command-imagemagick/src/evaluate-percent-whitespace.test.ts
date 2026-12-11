import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI, big-endian RGBA16.

    it.each([
        ["20 %", "00145c5caaaa8080"],
        ["20\t%", "00145c5caaaa8080"],
        ["2e1 %", "00145c5caaaa8080"],
        ["20", "00145c5caaaa8080"],
        ["20%", "33335c5caaaa8080"],
        [" 20%", "33335c5caaaa8080"],
        ["20% ", "33335c5caaaa8080"],
        ["2e1%", "33335c5caaaa8080"],
    ])(`sync: distinguishes the percent suffix in %j`, async (operand, expected) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#345caa80", "-channel", "R", "-evaluate", "Set", operand,
            "+channel", "-depth", "16", "-endian", "MSB", "rgba:/out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
