import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: opaque canvas expansion does not activate alpha.

    it.each([
        { alpha: "Off", operation: ["-border", "1"], expected: "000000000000000000" },
        { alpha: "Off", operation: ["-extent", "2x1"], expected: "0000" },
        { alpha: "Deactivate", operation: ["-extent", "2x1"], expected: "0000" },
        { alpha: "Off", operation: [], expected: "00" },
        { alpha: "On", operation: ["-extent", "2x1"], expected: "ffff" },
        { alpha: "On", operation: ["-border", "1"], expected: "ffffffffffffffffff" }
    ])(`sync: separates alpha after $alpha and $operation`, async ({ alpha, operation, expected }) => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const argv = ["xc:#80402060", "-alpha", alpha, ...operation,
            "-channel", "A", "-separate", "+channel", "-depth", "8", "gray:out"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
