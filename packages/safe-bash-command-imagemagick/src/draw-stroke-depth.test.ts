import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { options: ["-draw", "line 0,0 1,0"], expected: "aaab567889ab".repeat(2) + "2345567889ab".repeat(4) },
        { options: [], expected: "2345567889ab".repeat(6) },
        { options: ["-fill", "#aaab567889ab", "+stroke", "-draw", "point 0,0"], expected: "aaab567889ab" + "2345567889ab".repeat(5) },
        { options: ["+stroke", "-draw", "stroke '#aaab567889ab' line 0,0 1,0"], expected: "aaab567889ab".repeat(2) + "2345567889ab".repeat(4) },
        { options: ["-draw", "push graphic-context stroke red pop graphic-context line 0,0 1,0"], expected: "aaab567889ab".repeat(2) + "2345567889ab".repeat(4) },
    ])(`sync: preserves 16-bit stroke samples with $options`, async ({ options, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", "3x2", "xc:#2345567889ab", "-fill", "none", "-stroke", "#aaab567889ab", "+antialias",
            ...options, "-depth", "16", "-endian", "MSB", "rgb:out.rgb"];

        const stderr = "";

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("out.rgb")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
