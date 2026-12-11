import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { expression: "|r", expected: "808080c0" },
        { expression: "|r;g", expected: "808080c050505060" },
        { expression: "r,|g", expected: "202040c0" },
        { expression: "||r=>g", expected: "808080c0" },
        { expression: "|r=>g", expected: "208080c0" },
        { expression: "|r,g", expected: "805080c0" },
        { expression: "|r;g;b", expected: "808080c05050506030303060" },
        { expression: "|||r", expected: "803080c0" },
        { expression: "r;|g", expected: "202020c0204080c0" },
        { expression: undefined, expected: "204080c08050306030a0f080" },
    ])(`reads channel-fx source selectors in sync: $expression`, async ({ expression, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI; source colors and alpha differ.

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#204080c0", "xc:#80503060", "xc:#30a0f080", ...(expression ? ["-channel-fx", expression] : []), "-depth", "8", "rgba:-"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = result.stdoutBytes!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
