import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const beforeInput of [true, false]) {
        it.each([
            { value: "MSB", operand: "%[option:bo]", expected: "123456789abc" },
            { value: "LSB", operand: "%[option:bo]", expected: "34127856bc9a" },
            { value: "mSb", operand: "%[option:bo]", expected: "123456789abc" },
            { value: "MSB", operand: "%[bo]", expected: "123456789abc" },
            { value: "M", operand: "%[option:bo]SB", expected: "123456789abc" },
            { value: "MSB", operand: "MSB", expected: "123456789abc" },
            { value: "invalid", operand: "%[option:bo]", expected: undefined }
        ])(`sync: expands $operand=$value (before input: ${beforeInput})`, async ({ value, operand, expected }) => {
            const settings = ["-set", "option:bo", value, "-endian", operand];
            const input = ["xc:#123456789abc"];
            const argv = [...(beforeInput ? [...settings, ...input] : [...input, ...settings]),
                "-set", "option:bo", "invalid", "-depth", "16", "-write", "rgb:/out", "rgb:-"];

            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const stderr = "";

            const result = runMagickCliSync(argv, files);
            const error = typeof result.stderr === "string" ? result.stderr : stderr;
            const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
            const written = files.get("/out")!;
            expect(result.exitCode, error).toBe(expected === undefined ? 1 : 0);
            if (expected === undefined) {
                expect(error).toContain("unrecognized endian type 'invalid'");
                expect(output).toHaveLength(0);
                expect(written).toEqual(keep);
            } else {
                expect(error).toBe("");
                expect(output.toString("hex")).toBe(expected);
                expect(Buffer.from(written).toString("hex")).toBe(expected);
            }
        });
    }
