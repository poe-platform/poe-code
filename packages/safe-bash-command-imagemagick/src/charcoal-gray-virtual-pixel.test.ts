import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete RGBA8 output for the inline fixtures.

    it.each([
        { method: "gray", expected: "f1f1f1ff929292ff0e0e0eff" },
        { method: "background", expected: "f1f1f1ff929292ff0e0e0eff" },
        { method: "edge", expected: "fcfcfcff969696ff1c1c1cff" },
    ])(`sync: charcoal matches native $method virtual pixels`, async ({ method, expected }) => {
        const args = ["xc:#505860", "xc:#789080", "xc:#d0c0a0", "+append",
            "-background", "#800080008000", "-virtual-pixel", method,
            "-charcoal", "1x1", "-depth", "8", "rgba:-"];
        const chunks: Uint8Array[] = [];
        let stderr = "";

        const result = runMagickCliSync(args, new Map());
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
