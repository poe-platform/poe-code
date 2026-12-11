import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { expression: "r=>g;b=>g", expected: "202080c0208080c0" },
        { expression: "r=>g", expected: "202080c0" },
        { expression: "b=>g", expected: "208080c0" },
        { expression: "r;g", expected: "202020c0404040c0" },
    ])(`emits independent channel-fx frames in sync: $expression`, async ({ expression, expected }) => {
        // Native ImageMagick 7.1.2-35 Q16-HDRI, including the single-frame controls.

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#204080c0", "-channel-fx", expression, "-depth", "8", "rgba:-"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = result.stdoutBytes!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
