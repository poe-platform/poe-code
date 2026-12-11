import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["2x1", "gradient:#123456789abc-#abcdef012345", "123456789abcabcdef012345"],
        ["2x1", "gradient:#121256569a9a-#ababeeee2323", "121256569a9aababeeee2323"],
        ["1x5", "gradient:black-white", "000000000000400040004000800080008000bfffbfffbfffffffffffffff"],
        ["3x1", "radial-gradient:#123456789abc-#abcdef012345", "abcdef012345123456789abcabcdef012345"]
    ])(`sync: preserves color stops in %s %s`, async (size, input, expected) => {
        const args = ["-size", size, input, "-depth", "16", "-endian", "MSB", "rgb:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });

    it.each([
        ["gradient:red-blue-green", 1, ""],
        ["gradient:red-blue", 0, "ff0000ff0000ffff"],
        ["radial-gradient:red-blue-green", 1, ""]
    ])(`sync: validates all color tokens in %s`, async (input, exitCode, hex) => {
        const args = ["-size", "2x1", "-background", "white", input, "-depth", "8", "rgba:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(exitCode);
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(output).toString("hex")).toBe(hex);
        const error = result.stderr;
        if (exitCode) expect(error).toContain("blue-green");
        else expect(error).toBe("");
    });
