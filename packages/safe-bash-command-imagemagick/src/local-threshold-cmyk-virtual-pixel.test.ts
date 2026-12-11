import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete raw CMYK reference bytes from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { method: "white", expected: "0000000000000000" },
        { method: "gray", expected: "000000ff00000000" },
        { method: "black", expected: "000000ff000000ff" },
        { method: "edge", expected: "000000ff00000000" },
    ])(`sync: thresholds CMYK black ink with $method virtual pixels`, async ({ method, expected }) => {
        const args = ["xc:#505050", "xc:#909090", "+append", "-colorspace", "CMYK",
            "-virtual-pixel", method, "-lat", "3x3", "-depth", "8", "cmyk:-"];
        const files = new Map<string, Uint8Array>();

        const stdout: Uint8Array[] = [];
        let stderr = "";
        const result = runMagickCliSync(args, files);
        stderr = String(result.stderr);
        if ("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array) stdout.push(result.stdoutBytes);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(Buffer.concat(stdout).toString("hex")).toBe(expected);
    });
