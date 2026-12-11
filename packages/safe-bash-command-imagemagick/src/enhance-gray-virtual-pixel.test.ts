import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: gray borders are exactly half the quantum range.

    it.each([
        { method: "gray", expected: "801780178017" },
        { method: "background", expected: "808180818081" },
        { method: "edge", expected: "808180818081" },
    ])(`sync: enhances with native $method virtual-pixel precision`, async ({ method, expected }) => {

        const args = ["xc:#808080", "-background", "#808080", "-virtual-pixel", method,
            "-enhance", "-depth", "16", "-endian", "MSB", "rgb:-"];
        const chunks: Uint8Array[] = [];
        let stderr = "";
        const result = runMagickCliSync(args, new Map());
        stderr = String(result.stderr);
        expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
